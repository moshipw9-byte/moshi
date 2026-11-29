import { exports } from "cloudflare:workers";

let ipCounter = 1;
/** A fresh client address per call site, so rate limits do not leak between tests. */
export function newIp(): string {
  const n = ipCounter++;
  return `198.51.${(n >> 8) & 255}.${n & 255}`;
}

export function b64u(b: Uint8Array): string {
  let s = "";
  for (const x of b) s += String.fromCharCode(x);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
export function rand(n: number): Uint8Array {
  const out = new Uint8Array(n);
  for (let i = 0; i < n; i += 65536) crypto.getRandomValues(out.subarray(i, Math.min(n, i + 65536)));
  return out;
}
export async function sha256b64u(b: Uint8Array) {
  return b64u(new Uint8Array(await crypto.subtle.digest("SHA-256", b)));
}

/** A structurally valid v1 envelope (random bytes after the header; the server cannot tell). */
export function fakeEnvelope(kind = 1, size = 4096): string {
  const b = rand(size + 70);
  b[0] = 1;
  b[1] = kind;
  return b64u(b);
}

export function fakeChunk(size = 4096): Uint8Array {
  const b = rand(size + 70);
  b[0] = 1;
  b[1] = 3;
  return b;
}

export async function call(path: string, init: RequestInit & { ip?: string } = {}) {
  const headers = new Headers(init.headers);
  headers.set("CF-Connecting-IP", init.ip ?? newIp());
  if (init.body && typeof init.body === "string") headers.set("Content-Type", "application/json");
  return (exports as any).default.fetch(new Request(`https://moshi.test${path}`, { ...init, headers }));
}

export interface SlotFixture {
  locator: string;
  burn: Uint8Array;
  kill: Uint8Array;
  envelope: string;
}

export async function postSlot(opts: { ttl?: number; blobs?: string[]; kind?: number; ip?: string } = {}) {
  const fx: SlotFixture = { locator: b64u(rand(32)), burn: rand(32), kill: rand(32), envelope: fakeEnvelope(opts.kind ?? 1) };
  const res = await call(`/v1/slots/${fx.locator}`, {
    method: "POST",
    ip: opts.ip,
    body: JSON.stringify({
      envelope: fx.envelope,
      burn_hash: await sha256b64u(fx.burn),
      kill_hash: await sha256b64u(fx.kill),
      ttl: opts.ttl ?? 86400,
      blobs: opts.blobs ?? [],
    }),
  });
  return { fx, res };
}
