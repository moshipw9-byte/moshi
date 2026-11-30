// Moshi Worker: serves the static client and the /v1/ API.
//
// Logging rule (BRIEF 7.3): this file never writes to the console or any other
// logging. Do not add any. tests/api/static.test.ts enforces this.

import { DurableObject } from "cloudflare:workers";
// Only the default handler and the Durable Object class may be exported from this module:
// the Workers runtime refuses to start if the entry module exports anything else.
import { LOCK_MS, SECURITY_HEADERS, STATS_WEEKS, TTLS, isoWeek, wrapKeysFromEnv, type StatField } from "./shared.ts";

export interface Env {
  ASSETS: Fetcher;
  SLOTS: DurableObjectNamespace<Slot>;
  /** One object holding weekly totals only (DECISIONS.md D-056). */
  STATS: DurableObjectNamespace<Stats>;
  BLOBS: R2Bucket;
  /** Slot GET and slot creation POST, shared (DECISIONS.md D-021). */
  SLOT_LIMIT: RateLimit;
  POST_LIMIT: RateLimit;
  /** base64url of 32 random bytes. */
  LOCATOR_PEPPER: string;
  /** Owner's access key for the private weekly totals; 32+ characters. Unset = no access at all. */
  STATS_KEY?: string;
  /**
   * Wrap keys: one secret per key, named WRAP_KEY_<yyyymmdd> (the rotation date), each the
   * base64url of 32 random bytes. The newest is current. See DECISIONS.md D-009.
   */
  [wrapKey: `WRAP_KEY_${string}`]: string;
}

// ------------------------------------------------------------- constants

/** Protocol version byte (DECISIONS.md D-020). */
const PROTOCOL_VERSION = 0x02;
/** Version 2 envelope overhead: 1 version byte + 24 + 12 nonces + 2 x 16 tags. */
const ENVELOPE_OVERHEAD = 69;
const ENVELOPE_SIZES = [4096, 16384, 65536].map((n) => n + ENVELOPE_OVERHEAD);
const CHUNK_MAX = 1048576 + ENVELOPE_OVERHEAD;
const MAX_BLOBS = 10;
const B64U = /^[A-Za-z0-9_-]+$/;
/** Largest JSON body we read for a slot POST: 64 KiB envelope in base64url plus fields. */
const MAX_SLOT_BODY = 90 * 1024 + 4096;
const MAX_TOKEN_BODY = 1024;

// --------------------------------------------------------------- headers



const CORS_HEADERS: Record<string, string> = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST",
  "Access-Control-Allow-Headers": "Content-Type",
  "Access-Control-Max-Age": "86400",
};

/** Headers that could identify a client or the platform and that we never pass through. */
const STRIP_HEADERS = ["set-cookie", "server-timing", "x-powered-by", "etag", "last-modified"];

function withHeaders(res: Response, opts: { api: boolean; cache?: string }): Response {
  const h = new Headers(res.headers);
  for (const k of STRIP_HEADERS) h.delete(k);
  for (const [k, v] of Object.entries(SECURITY_HEADERS)) h.set(k, v);
  if (opts.cache) h.set("Cache-Control", opts.cache);
  if (opts.api) for (const [k, v] of Object.entries(CORS_HEADERS)) h.set(k, v);
  return new Response(res.body, { status: res.status, headers: h });
}

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

/** The one and only "not found" response. Identical bytes for every failure case. */
function notFound(): Response {
  return new Response('{"error":"not_found"}', { status: 404, headers: { "Content-Type": "application/json" } });
}

const empty = (status: number) => new Response(null, { status });
const badRequest = () => json(400, { error: "bad_request" });
const tooMany = () => json(429, { error: "rate_limited" });

// ----------------------------------------------------------------- utils

function b64uDecode(s: string): Uint8Array | null {
  if (!B64U.test(s) || s.length % 4 === 1) return null;
  try {
    const bin = atob(s.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((s.length + 3) % 4));
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  } catch {
    return null;
  }
}

function b64uEncode(b: Uint8Array): string {
  let s = "";
  for (const x of b) s += String.fromCharCode(x);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function toHex(b: ArrayBuffer): string {
  return [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, "0")).join("");
}

/** Uniform random integer in [lo, hi] from the CSPRNG. */
function randomInt(lo: number, hi: number): number {
  const r = new Uint32Array(1);
  crypto.getRandomValues(r);
  return lo + (r[0]! % (hi - lo + 1));
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** Read a body up to `max` bytes; null if larger. */
async function readCapped(req: Request, max: number): Promise<Uint8Array | null> {
  const len = req.headers.get("Content-Length");
  if (len !== null && Number(len) > max) return null;
  if (!req.body) return new Uint8Array(0);
  const reader = req.body.getReader();
  const parts: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.length;
    if (total > max) {
      await reader.cancel();
      return null;
    }
    parts.push(value);
  }
  const out = new Uint8Array(total);
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}

async function readJson(req: Request, max: number): Promise<Record<string, unknown> | null> {
  const bytes = await readCapped(req, max);
  if (!bytes) return null;
  try {
    const v = JSON.parse(new TextDecoder().decode(bytes)) as unknown;
    return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/** A 32-byte value in base64url (locator, burn or kill token, or a SHA-256 hash). */
function isB64u32(v: unknown): v is string {
  return typeof v === "string" && v.length === 43 && b64uDecode(v)?.length === 32;
}

function isBlobId(v: unknown): v is string {
  return typeof v === "string" && v.length === 22 && b64uDecode(v)?.length === 16;
}

function validEnvelope(v: unknown): v is string {
  if (typeof v !== "string") return false;
  const b = b64uDecode(v);
  return !!b && ENVELOPE_SIZES.includes(b.length) && b[0] === PROTOCOL_VERSION;
}

async function slotId(env: Env, locator: Uint8Array): Promise<string> {
  const pepper = b64uDecode(env.LOCATOR_PEPPER);
  if (!pepper || pepper.length < 32) throw new Error("LOCATOR_PEPPER misconfigured");
  const key = await crypto.subtle.importKey("raw", pepper, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return toHex(await crypto.subtle.sign("HMAC", key, locator));
}

function clientKey(req: Request): string {
  // Used only as the in-memory key of Cloudflare's rate-limit counter. Never stored or logged.
  return req.headers.get("CF-Connecting-IP") ?? "unknown";
}

// ---------------------------------------------------------------- router

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    const url = new URL(req.url);
    const path = url.pathname;

    if (path.startsWith("/v1/")) {
      let res: Response;
      try {
        res = await api(req, env, path);
      } catch {
        // Never echo internals. A misconfiguration shows as a generic 500.
        res = json(500, { error: "server_error" });
      }
      return withHeaders(res, { api: true });
    }

    if (req.method !== "GET" && req.method !== "HEAD") return withHeaders(empty(405), { api: false });

    // All screens live at "/". Anything else that is not a hashed asset is a plain 404.
    const assetPath = path === "/" ? "/index.html" : path === "/stats" ? "/stats.html" : path;
    const res = await env.ASSETS.fetch(new Request(new URL(assetPath, url.origin), { method: req.method }));
    if (path === "/" || path === "/index.html") return withHeaders(res, { api: false });
    // esbuild names files with an 8-character base32 hash, e.g. app.Q7TOSYYO.js (DECISIONS.md D-060).
    if (res.ok && /^\/assets\/[^/]+\.[A-Z0-9]{8}\.[a-z0-9]+$/.test(path)) {
      return withHeaders(res, { api: false, cache: "public, max-age=31536000, immutable, no-transform" });
    }
    return withHeaders(res, { api: false });
  },
} satisfies ExportedHandler<Env>;

async function api(req: Request, env: Env, path: string): Promise<Response> {
  if (req.method === "OPTIONS") return empty(204);

  const slotMatch = /^\/v1\/slots\/([A-Za-z0-9_-]{43})(\/burn|\/kill)?$/.exec(path);
  if (slotMatch) return slotRoute(req, env, slotMatch[1]!, slotMatch[2]);

  if (path === "/v1/stats" && req.method === "GET") {
    // Private (DECISIONS.md D-057): without the owner's key this answers exactly like an unknown path.
    const { success } = await env.POST_LIMIT.limit({ key: clientKey(req) });
    if (!success) return tooMany();
    if (!(await statsKeyMatches(env, req.headers.get("Authorization")))) return notFound();
    const weeks = await env.STATS.get(env.STATS.idFromName("stats")).report();
    return json(200, { weeks });
  }

  if (path === "/v1/blobs" && req.method === "POST") {
    const { success } = await env.POST_LIMIT.limit({ key: clientKey(req) });
    if (!success) return tooMany();
    const body = await readCapped(req, CHUNK_MAX);
    if (!body || body.length < ENVELOPE_OVERHEAD || body[0] !== PROTOCOL_VERSION) return badRequest();
    const id = b64uEncode(crypto.getRandomValues(new Uint8Array(16)));
    await env.BLOBS.put(id, body);
    return json(201, { blob: id });
  }

  const blobMatch = /^\/v1\/blobs\/([A-Za-z0-9_-]{22})$/.exec(path);
  if (blobMatch && req.method === "GET") {
    if (!isBlobId(blobMatch[1])) return notFound();
    const obj = await env.BLOBS.get(blobMatch[1]!);
    if (!obj) return notFound();
    return new Response(obj.body, { status: 200, headers: { "Content-Type": "application/octet-stream" } });
  }

  return notFound();
}

async function slotRoute(req: Request, env: Env, locatorStr: string, action: string | undefined): Promise<Response> {
  // Every slot response, success or failure, waits a random 50 to 150 ms (BRIEF 7.1).
  const delay = sleep(randomInt(50, 150));
  const res = await slotInner(req, env, locatorStr, action);
  await delay;
  return res;
}

async function slotInner(req: Request, env: Env, locatorStr: string, action: string | undefined): Promise<Response> {
  const isGet = req.method === "GET" && !action;
  const isPost = req.method === "POST";
  if (!isGet && !isPost) return notFound();

  // Collecting and creating share the strict limit, so that POST cannot be used as a cheaper
  // test of whether a message is waiting (DECISIONS.md D-021). Burn and kill use the POST limit.
  const limiter = isGet || !action ? env.SLOT_LIMIT : env.POST_LIMIT;
  const { success } = await limiter.limit({ key: clientKey(req) });
  if (!success) return tooMany();

  const locator = b64uDecode(locatorStr);
  if (!locator || locator.length !== 32) return isGet ? notFound() : action ? empty(204) : badRequest();
  const stub = env.SLOTS.get(env.SLOTS.idFromName(await slotId(env, locator)));

  if (isGet) {
    const envelope = await stub.collect();
    return envelope === null ? notFound() : json(200, { envelope });
  }

  if (action === "/burn" || action === "/kill") {
    const body = await readJson(req, MAX_TOKEN_BODY);
    const field = action === "/burn" ? "burn" : "kill";
    const token = body?.[field];
    // 204 always, whether or not anything was destroyed.
    if (isB64u32(token)) await stub.destroyIfToken(field, token);
    return empty(204);
  }

  const body = await readJson(req, MAX_SLOT_BODY);
  if (!body) return badRequest();
  const { envelope, burn_hash, kill_hash, ttl, blobs } = body;
  if (
    !validEnvelope(envelope) ||
    !isB64u32(burn_hash) ||
    !isB64u32(kill_hash) ||
    typeof ttl !== "number" ||
    !(TTLS as readonly number[]).includes(ttl) ||
    !Array.isArray(blobs) ||
    blobs.length > MAX_BLOBS ||
    !blobs.every(isBlobId) ||
    new Set(blobs).size !== blobs.length
  ) {
    return badRequest();
  }
  const stored = await stub.store({ envelope, burn_hash, kill_hash, ttl, blobs: blobs as string[] });
  return stored ? json(201, {}) : json(409, { error: "occupied" });
}

// --------------------------------------------------------- Durable Object

interface StoreInput {
  envelope: string;
  burn_hash: string;
  kill_hash: string;
  ttl: number;
  blobs: string[];
}

const SLOT_TABLE = `CREATE TABLE IF NOT EXISTS slot (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  kid TEXT NOT NULL,
  iv BLOB NOT NULL,
  wrapped BLOB NOT NULL,
  burn_hash TEXT NOT NULL,
  kill_hash TEXT NOT NULL,
  blobs TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  opened_at INTEGER
)`;

async function wrapKey(raw: string, usage: "encrypt" | "decrypt"): Promise<CryptoKey> {
  const bytes = b64uDecode(raw);
  if (!bytes || bytes.length !== 32) throw new Error("wrap key misconfigured");
  return crypto.subtle.importKey("raw", bytes, "AES-GCM", false, [usage]);
}

/** Constant-time comparison of two equal-length strings. */
function safeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}

/**
 * One object per message slot. Holds at most one message.
 * Row layout is exactly BRIEF 6.5: wrapped envelope, burn_hash, kill_hash, blob ids, expires_at, opened_at.
 */
export class Slot extends DurableObject<Env> {
  private sql: SqlStorage;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
  }

  /**
   * The table is created only when a message is stored, so that a GET, burn or kill on an
   * empty slot leaves nothing behind in storage (not even a record that the slot was asked for).
   */
  private ensureTable(): void {
    this.sql.exec(SLOT_TABLE);
  }

  private hasTable(): boolean {
    return this.sql.exec("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'slot'").toArray().length > 0;
  }

  private row() {
    if (!this.hasTable()) return null;
    const rows = this.sql
      .exec<{
        kid: string;
        iv: ArrayBuffer;
        wrapped: ArrayBuffer;
        burn_hash: string;
        kill_hash: string;
        blobs: string;
        expires_at: number;
        opened_at: number | null;
      }>("SELECT kid, iv, wrapped, burn_hash, kill_hash, blobs, expires_at, opened_at FROM slot WHERE id = 1")
      .toArray();
    return rows[0] ?? null;
  }

  /** Store a message. Returns false if the slot is occupied. */
  async store(input: StoreInput): Promise<boolean> {
    const existing = this.row();
    if (existing) {
      if (Date.now() < existing.expires_at && existing.opened_at === null) return false;
      if (existing.opened_at !== null && Date.now() < existing.opened_at + LOCK_MS && Date.now() < existing.expires_at) {
        return false;
      }
      await this.destroy();
    }
    const wk = wrapKeysFromEnv(this.env);
    const key = await wrapKey(wk.keys[wk.current]!, "encrypt");
    this.ensureTable();
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const plain = new TextEncoder().encode(input.envelope);
    const wrapped = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, plain);
    const expires = Date.now() + input.ttl * 1000;
    this.sql.exec(
      "INSERT INTO slot (id, kid, iv, wrapped, burn_hash, kill_hash, blobs, expires_at, opened_at) VALUES (1, ?, ?, ?, ?, ?, ?, ?, NULL)",
      wk.current,
      iv.buffer,
      wrapped,
      input.burn_hash,
      input.kill_hash,
      JSON.stringify(input.blobs),
      expires,
    );
    await this.ctx.storage.setAlarm(expires);
    this.ctx.waitUntil(count(this.env, "sent"));
    return true;
  }

  /** First collection returns the envelope and locks the slot. Every other case returns null. */
  async collect(): Promise<string | null> {
    const r = this.row();
    if (!r) return null;
    const now = Date.now();
    if (now >= r.expires_at) {
      if (r.opened_at === null) this.ctx.waitUntil(count(this.env, "expired"));
      await this.destroy();
      return null;
    }
    // Reopening (DECISIONS.md D-064): within the 10-minute lock after the first opening, the same
    // sentence (which is what the locator proves) gets the message again, so a lost answer or a
    // reloaded page does not lose it. Burn, kill or the end of the lock destroys it.
    const reopen = r.opened_at !== null;
    if (reopen && now >= r.opened_at! + LOCK_MS) return null;
    const wk = wrapKeysFromEnv(this.env);
    const raw = wk.keys[r.kid];
    if (!raw) {
      // The wrap key was retired and deleted: the data is unreadable by design.
      await this.destroy();
      return null;
    }
    const key = await wrapKey(raw, "decrypt");
    const plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv: new Uint8Array(r.iv) }, key, r.wrapped);
    if (!reopen) {
      this.sql.exec("UPDATE slot SET opened_at = ? WHERE id = 1", now);
      await this.ctx.storage.setAlarm(Math.min(r.expires_at, now + LOCK_MS));
      this.ctx.waitUntil(count(this.env, "collected"));
    }
    return new TextDecoder().decode(plain);
  }

  /** Destroy the slot if SHA-256(token) matches the stored burn or kill hash. Silent either way. */
  async destroyIfToken(field: "burn" | "kill", token: string): Promise<void> {
    const r = this.row();
    if (!r) return;
    const bytes = b64uDecode(token);
    if (!bytes) return;
    const hash = b64uEncode(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)));
    if (safeEqual(hash, field === "burn" ? r.burn_hash : r.kill_hash)) await this.destroy();
  }

  async alarm(): Promise<void> {
    const r = this.row();
    if (!r) {
      await this.ctx.storage.deleteAll();
      return;
    }
    const now = Date.now();
    const due = r.opened_at !== null ? Math.min(r.expires_at, r.opened_at + LOCK_MS) : r.expires_at;
    if (now >= due && r.opened_at === null) this.ctx.waitUntil(count(this.env, "expired"));
    if (now >= due) await this.destroy();
    else await this.ctx.storage.setAlarm(due);
  }

  /** Delete the R2 objects, the SQLite row and all Durable Object storage, including the alarm. */
  private async destroy(): Promise<void> {
    const r = this.row();
    if (r) {
      const blobs = JSON.parse(r.blobs) as string[];
      if (blobs.length) await this.env.BLOBS.delete(blobs);
    }
    if (this.hasTable()) this.sql.exec("DELETE FROM slot");
    await this.ctx.storage.deleteAlarm();
    await this.ctx.storage.deleteAll();
  }
}

// ------------------------------------------------------------- weekly totals

/** Compare "Bearer <key>" with STATS_KEY in constant time (by comparing SHA-256 digests). */
async function statsKeyMatches(env: Env, header: string | null): Promise<boolean> {
  const key = env.STATS_KEY ?? "";
  if (key.length < 32 || !header?.startsWith("Bearer ")) return false;
  const digest = async (v: string) => new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(v)));
  const [a, b] = await Promise.all([digest(header.slice(7)), digest(key)]);
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a[i]! ^ b[i]!;
  return d === 0;
}

/** Add one to this week's total. A failure here must never affect a message. */
async function count(env: Env, field: StatField): Promise<void> {
  try {
    await env.STATS.get(env.STATS.idFromName("stats")).bump(field);
  } catch {
    /* counting is best effort */
  }
}

/**
 * Holds three numbers per ISO week and nothing else: messages posted, collected, and expired
 * unread. No times, addresses, slot ids or anything per person. Weeks older than 52 are deleted.
 */
export class Stats extends DurableObject<Env> {
  private sql: SqlStorage;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    this.sql.exec(
      "CREATE TABLE IF NOT EXISTS weekly (week TEXT PRIMARY KEY, sent INTEGER NOT NULL DEFAULT 0, collected INTEGER NOT NULL DEFAULT 0, expired INTEGER NOT NULL DEFAULT 0)",
    );
  }

  async bump(field: StatField): Promise<void> {
    if (field !== "sent" && field !== "collected" && field !== "expired") return;
    const now = Date.now();
    this.sql.exec(
      `INSERT INTO weekly (week, ${field}) VALUES (?, 1) ON CONFLICT(week) DO UPDATE SET ${field} = ${field} + 1`,
      isoWeek(now),
    );
    this.sql.exec("DELETE FROM weekly WHERE week < ?", isoWeek(now - STATS_WEEKS * 7 * 86400000));
  }

  async report(): Promise<{ week: string; sent: number; collected: number; expired: number }[]> {
    return this.sql
      .exec<{ week: string; sent: number; collected: number; expired: number }>(
        "SELECT week, sent, collected, expired FROM weekly ORDER BY week DESC LIMIT ?",
        STATS_WEEKS,
      )
      .toArray();
  }
}
