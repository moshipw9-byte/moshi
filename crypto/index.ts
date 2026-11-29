// Moshi protocol version 2: shared cryptography for the client (and test tools).
// Every constant in this file is part of protocol version 2. Changing any of
// them requires a new protocol version (see BRIEF section 6).
//
// Version 2 is version 1 of the brief with one change (DECISIONS.md D-020): the
// kind byte (message or decoy) moves from the clear header into the encrypted,
// padded plaintext, so stored data never shows which slots are decoys.
// Key derivation is unchanged, so its "moshi/v1/..." labels stay as they are.
// Version 1 was never deployed and is not accepted.
//
// Runs anywhere the Web Crypto API is global: browsers, Web Workers,
// Cloudflare Workers and Node 20+.

import { argon2id } from "hash-wasm";
import { xchacha20poly1305 } from "@noble/ciphers/chacha.js";

export const VERSION = 0x02;
/** Kinds, carried inside the encryption. */
export const KIND_MESSAGE = 0x01;
export const KIND_DECOY = 0x02;
/** Additional-data domain bytes. Never transmitted. */
const AAD_SLOT = 0x00;
const AAD_CHUNK = 0x03;

export const ARGON2 = Object.freeze({
  iterations: 3,
  memoryKiB: 65536,
  parallelism: 1,
  length: 32,
});

export const INFO = Object.freeze({
  locator: "moshi/v1/locator",
  xchacha: "moshi/v1/xchacha",
  aesgcm: "moshi/v1/aesgcm",
  burn: "moshi/v1/burn",
  fileXchacha: "moshi/v1/file/xchacha",
  fileAesgcm: "moshi/v1/file/aesgcm",
});

/** Message plaintext buckets (BRIEF 6.4). */
export const MESSAGE_BUCKETS = [4096, 16384, 65536] as const;
/** File chunk buckets. The last chunk of a file is padded so the server learns only a coarse size. */
export const CHUNK_BUCKETS = [4096, 16384, 65536, 262144, 1048576] as const;
/** Bytes of file data per chunk: 1 MiB padded bucket minus the 4-byte length prefix. */
export const CHUNK_DATA_BYTES = 1048576 - 4;
/** Largest message plaintext: 64 KiB bucket minus the kind byte and the 4-byte length. */
export const MAX_PLAINTEXT_BYTES = 65536 - 5;

const HEADER_BYTES = 1;
const NONCE_A_BYTES = 24;
const NONCE_B_BYTES = 12;
const TAG_BYTES = 16;
/** version | nonce_a | nonce_b, then ciphertext with two 16-byte tags: 69 bytes. */
export const ENVELOPE_OVERHEAD = HEADER_BYTES + NONCE_A_BYTES + NONCE_B_BYTES + 2 * TAG_BYTES;

const subtle = globalThis.crypto.subtle;
const enc = new TextEncoder();
const dec = new TextDecoder("utf-8", { fatal: true });

type Bytes = Uint8Array<ArrayBuffer>;

// ---------------------------------------------------------------- utilities

export function randomBytes(n: number): Bytes {
  const out = new Uint8Array(n);
  // getRandomValues accepts at most 65,536 bytes per call.
  for (let i = 0; i < n; i += 65536) globalThis.crypto.getRandomValues(out.subarray(i, Math.min(n, i + 65536)));
  return out;
}

/** Overwrite a buffer with zeros. Safe to call with undefined. */
export function wipe(...bufs: (Uint8Array | undefined | null)[]): void {
  for (const b of bufs) if (b) b.fill(0);
}

export async function sha256(data: Uint8Array): Promise<Bytes> {
  return new Uint8Array(await subtle.digest("SHA-256", data as Bytes));
}

export function concat(...parts: Uint8Array[]): Bytes {
  let len = 0;
  for (const p of parts) len += p.length;
  const out = new Uint8Array(len);
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}

export function toHex(b: Uint8Array): string {
  let s = "";
  for (const x of b) s += x.toString(16).padStart(2, "0");
  return s;
}

export function fromHex(h: string): Bytes {
  if (h.length % 2 !== 0 || /[^0-9a-f]/i.test(h)) throw new Error("bad hex");
  const out = new Uint8Array(h.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(h.slice(i * 2, i * 2 + 2), 16);
  return out;
}

const B64URL = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
const B64URL_REV = (() => {
  const t = new Int16Array(128).fill(-1);
  for (let i = 0; i < 64; i++) t[B64URL.charCodeAt(i)] = i;
  return t;
})();

/** base64url without padding. */
export function b64uEncode(b: Uint8Array): string {
  let s = "";
  let i = 0;
  for (; i + 2 < b.length; i += 3) {
    const n = (b[i]! << 16) | (b[i + 1]! << 8) | b[i + 2]!;
    s += B64URL[(n >> 18) & 63]! + B64URL[(n >> 12) & 63]! + B64URL[(n >> 6) & 63]! + B64URL[n & 63]!;
  }
  const rem = b.length - i;
  if (rem === 1) {
    const n = b[i]! << 16;
    s += B64URL[(n >> 18) & 63]! + B64URL[(n >> 12) & 63]!;
  } else if (rem === 2) {
    const n = (b[i]! << 16) | (b[i + 1]! << 8);
    s += B64URL[(n >> 18) & 63]! + B64URL[(n >> 12) & 63]! + B64URL[(n >> 6) & 63]!;
  }
  return s;
}

/** Strict base64url decoder: rejects padding, other alphabets and non-canonical trailing bits. */
export function b64uDecode(s: string): Bytes {
  if (s.length % 4 === 1) throw new Error("bad base64url");
  const out = new Uint8Array(Math.floor((s.length * 3) / 4));
  let o = 0;
  let acc = 0;
  let bits = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    const v = c < 128 ? B64URL_REV[c]! : -1;
    if (v < 0) throw new Error("bad base64url");
    acc = (acc << 6) | v;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out[o++] = (acc >> bits) & 0xff;
    }
  }
  if (bits > 0 && (acc & ((1 << bits) - 1)) !== 0) throw new Error("bad base64url");
  return out;
}

// ------------------------------------------------------ 6.1 normalisation

/**
 * NFKC, locale-free lower case, collapse whitespace runs to one space, trim.
 * Nothing else: punctuation, accents and word order all count.
 */
export function normaliseSentence(input: string): string {
  return input.normalize("NFKC").toLowerCase().replace(/\s+/gu, " ").trim();
}

// ------------------------------------------------------- 6.2 key derivation

let saltCache: Bytes | undefined;

/** First 16 bytes of SHA-256("moshi/v1/argon2id"). */
export async function argon2Salt(): Promise<Bytes> {
  if (!saltCache) saltCache = (await sha256(enc.encode("moshi/v1/argon2id"))).slice(0, 16);
  return saltCache.slice();
}

/**
 * Argon2id over the UTF-8 bytes of an already-normalised sentence.
 * The caller owns the returned buffer and must wipe() it.
 */
export async function deriveMaster(normalisedSentence: string): Promise<Bytes> {
  const password = enc.encode(normalisedSentence);
  const salt = await argon2Salt();
  try {
    const out = await argon2id({
      password,
      salt,
      iterations: ARGON2.iterations,
      memorySize: ARGON2.memoryKiB,
      parallelism: ARGON2.parallelism,
      hashLength: ARGON2.length,
      outputType: "binary",
    });
    return new Uint8Array(out);
  } finally {
    wipe(password);
  }
}

async function hkdfBase(ikm: Uint8Array): Promise<CryptoKey> {
  return subtle.importKey("raw", ikm as Bytes, "HKDF", false, ["deriveBits", "deriveKey"]);
}

function hkdfParams(info: string): HkdfParams {
  return { name: "HKDF", hash: "SHA-256", salt: new Uint8Array(0), info: enc.encode(info) };
}

/** HKDF-SHA-256(ikm, salt = empty, info) -> 32 bytes. */
export async function hkdf32(ikm: Uint8Array, info: string): Promise<Bytes> {
  const base = await hkdfBase(ikm);
  return new Uint8Array(await subtle.deriveBits(hkdfParams(info), base, 256));
}

async function hkdfAesKey(base: CryptoKey, info: string): Promise<CryptoKey> {
  return subtle.deriveKey(hkdfParams(info), base, { name: "AES-GCM", length: 256 }, false, [
    "encrypt",
    "decrypt",
  ]);
}

/** Layer keys for one envelope. keyB never exists as raw bytes. */
export interface LayerKeys {
  /** XChaCha20-Poly1305 key. Raw bytes because @noble/ciphers needs them; wipe after use. */
  keyA: Bytes;
  /** AES-256-GCM key, non-extractable. */
  keyB: CryptoKey;
}

export interface SlotKeys extends LayerKeys {
  locator: Bytes;
  burn: Bytes;
}

/** Derive the four slot sub-keys from the master key. Does not wipe master. */
export async function deriveSlotKeys(master: Uint8Array): Promise<SlotKeys> {
  const base = await hkdfBase(master);
  const bits = async (info: string) => new Uint8Array(await subtle.deriveBits(hkdfParams(info), base, 256));
  return {
    locator: await bits(INFO.locator),
    keyA: await bits(INFO.xchacha),
    keyB: await hkdfAesKey(base, INFO.aesgcm),
    burn: await bits(INFO.burn),
  };
}

/** Convenience: sentence (raw user input) -> slot keys. Wipes the master key. */
export async function keysFromSentence(sentence: string): Promise<SlotKeys> {
  const master = await deriveMaster(normaliseSentence(sentence));
  try {
    return await deriveSlotKeys(master);
  } finally {
    wipe(master);
  }
}

export function wipeKeys(k: Partial<SlotKeys> | undefined): void {
  if (!k) return;
  wipe(k.locator, k.keyA, k.burn);
}

/** Layer keys for a file, from its random 32-byte file key. */
export async function deriveFileKeys(fileKey: Uint8Array): Promise<LayerKeys> {
  const base = await hkdfBase(fileKey);
  return {
    keyA: new Uint8Array(await subtle.deriveBits(hkdfParams(INFO.fileXchacha), base, 256)),
    keyB: await hkdfAesKey(base, INFO.fileAesgcm),
  };
}

// --------------------------------------------------------------- 6.4 padding

/**
 * Optional prefix bytes, then a 4-byte big-endian length, the data, and zero padding
 * up to the smallest bucket that fits. Messages use a 1-byte prefix (the kind); chunks use none.
 */
export function pad(data: Uint8Array, buckets: readonly number[] = MESSAGE_BUCKETS, prefix: Uint8Array = new Uint8Array(0)): Bytes {
  const head = prefix.length + 4;
  const size = buckets.find((b) => b >= data.length + head);
  if (size === undefined) throw new Error("too large");
  const out = new Uint8Array(size);
  out.set(prefix, 0);
  new DataView(out.buffer).setUint32(prefix.length, data.length, false);
  out.set(data, head);
  return out;
}

export function unpad(padded: Uint8Array, buckets: readonly number[] = MESSAGE_BUCKETS, prefixBytes = 0): Bytes {
  if (!buckets.includes(padded.length)) throw new Error("bad padding");
  const head = prefixBytes + 4;
  const len = new DataView(padded.buffer, padded.byteOffset, padded.byteLength).getUint32(prefixBytes, false);
  if (len > padded.length - head) throw new Error("bad padding");
  for (let i = head + len; i < padded.length; i++) if (padded[i] !== 0) throw new Error("bad padding");
  return padded.slice(head, head + len);
}

// ---------------------------------------------------- 6.4 two-layer envelope

export interface Nonces {
  a: Uint8Array; // 24 bytes
  b: Uint8Array; // 12 bytes
}

async function sealLayers(keys: LayerKeys, header: Bytes, aad: Bytes, padded: Bytes, nonces?: Nonces): Promise<Bytes> {
  const nonceA = nonces ? Uint8Array.from(nonces.a) : randomBytes(NONCE_A_BYTES);
  const nonceB = nonces ? Uint8Array.from(nonces.b) : randomBytes(NONCE_B_BYTES);
  if (nonceA.length !== NONCE_A_BYTES || nonceB.length !== NONCE_B_BYTES) throw new Error("bad nonce");
  const inner = xchacha20poly1305(keys.keyA, nonceA, aad).encrypt(padded);
  try {
    const outer = new Uint8Array(
      await subtle.encrypt({ name: "AES-GCM", iv: nonceB, additionalData: aad, tagLength: 128 }, keys.keyB, inner as Bytes),
    );
    return concat(header, nonceA, nonceB, outer);
  } finally {
    wipe(inner);
  }
}

async function openLayers(keys: LayerKeys, envelope: Uint8Array, aad: Bytes): Promise<Bytes> {
  if (envelope.length < ENVELOPE_OVERHEAD) throw new Error("bad envelope");
  const nonceA = envelope.slice(HEADER_BYTES, HEADER_BYTES + NONCE_A_BYTES);
  const nonceB = envelope.slice(HEADER_BYTES + NONCE_A_BYTES, HEADER_BYTES + NONCE_A_BYTES + NONCE_B_BYTES);
  const outer = envelope.slice(HEADER_BYTES + NONCE_A_BYTES + NONCE_B_BYTES);
  const inner = new Uint8Array(
    await subtle.decrypt({ name: "AES-GCM", iv: nonceB, additionalData: aad, tagLength: 128 }, keys.keyB, outer),
  );
  try {
    return xchacha20poly1305(keys.keyA, nonceA, aad).decrypt(inner) as Bytes;
  } finally {
    wipe(inner);
  }
}

/**
 * Encrypt message plaintext bytes into a version 2 envelope:
 *   version(0x02) | nonce_a(24) | nonce_b(12) | AES-GCM(key_b, XChaCha20-Poly1305(key_a, padded))
 * where padded = kind(1) | length(4, BE) | plaintext | zeros, to 4, 16 or 64 KiB.
 * Additional data for both layers: version | 0x00.
 * `nonces` is for test vectors only.
 */
export async function sealEnvelope(
  keys: LayerKeys,
  kind: typeof KIND_MESSAGE | typeof KIND_DECOY,
  plaintext: Uint8Array,
  nonces?: Nonces,
): Promise<Bytes> {
  if (kind !== KIND_MESSAGE && kind !== KIND_DECOY) throw new Error("bad kind");
  const padded = pad(plaintext, MESSAGE_BUCKETS, Uint8Array.of(kind));
  try {
    return await sealLayers(keys, Uint8Array.of(VERSION), Uint8Array.of(VERSION, AAD_SLOT), padded, nonces);
  } finally {
    wipe(padded);
  }
}

export async function openEnvelope(keys: LayerKeys, envelope: Uint8Array): Promise<{ kind: number; plaintext: Bytes }> {
  if (envelope.length < ENVELOPE_OVERHEAD) throw new Error("bad envelope");
  if (envelope[0] !== VERSION) throw new Error("unsupported version");
  const padded = await openLayers(keys, envelope, Uint8Array.of(VERSION, AAD_SLOT));
  try {
    const kind = padded[0]!;
    if (kind !== KIND_MESSAGE && kind !== KIND_DECOY) throw new Error("bad kind");
    return { kind, plaintext: unpad(padded, MESSAGE_BUCKETS, 1) };
  } finally {
    wipe(padded);
  }
}

function chunkAad(index: number): Bytes {
  if (!Number.isInteger(index) || index < 0 || index > 0xffffffff) throw new Error("bad index");
  const aad = new Uint8Array(6);
  aad[0] = VERSION;
  aad[1] = AAD_CHUNK;
  new DataView(aad.buffer).setUint32(2, index, false);
  return aad;
}

/**
 * Encrypt one file chunk (at most CHUNK_DATA_BYTES): version | nonce_a | nonce_b | ciphertext,
 * padded = length(4) | data | zeros. Additional data: version | 0x03 | index (4 bytes BE).
 */
export async function sealChunk(keys: LayerKeys, index: number, data: Uint8Array, nonces?: Nonces): Promise<Bytes> {
  if (data.length > CHUNK_DATA_BYTES) throw new Error("chunk too large");
  const padded = pad(data, CHUNK_BUCKETS);
  try {
    return await sealLayers(keys, Uint8Array.of(VERSION), chunkAad(index), padded, nonces);
  } finally {
    wipe(padded);
  }
}

export async function openChunk(keys: LayerKeys, index: number, envelope: Uint8Array): Promise<Bytes> {
  if (envelope.length < ENVELOPE_OVERHEAD || envelope[0] !== VERSION) throw new Error("bad chunk");
  const padded = await openLayers(keys, envelope, chunkAad(index));
  try {
    return unpad(padded, CHUNK_BUCKETS);
  } finally {
    wipe(padded);
  }
}

// ---------------------------------------------------------- 6.3 plaintext

export interface FileRef {
  blob: string;
  name: string;
  type: string;
  size: number;
  chunks: number;
  key: string;
}

/** Plaintext. For multi-chunk files `blob` holds the chunk ids joined by "." (DECISIONS.md D-005). */
export interface Plaintext {
  v: 1;
  text: string;
  files?: FileRef[];
  next_sentence?: string;
  kill?: string;
}

export const MAX_TEXT_CHARS = 2000;

export function encodePlaintext(p: Plaintext): Bytes {
  const obj: Record<string, unknown> = { v: 1, text: p.text };
  if (p.files && p.files.length) obj.files = p.files;
  if (p.next_sentence) obj.next_sentence = p.next_sentence;
  if (p.kill) obj.kill = p.kill;
  return enc.encode(JSON.stringify(obj));
}

export function decodePlaintext(bytes: Uint8Array): Plaintext {
  const obj = JSON.parse(dec.decode(bytes)) as unknown;
  if (!obj || typeof obj !== "object") throw new Error("bad plaintext");
  const o = obj as Record<string, unknown>;
  if (o.v !== 1 || typeof o.text !== "string") throw new Error("bad plaintext");
  const out: Plaintext = { v: 1, text: o.text };
  if (o.files !== undefined) {
    if (!Array.isArray(o.files) || o.files.length > 10) throw new Error("bad plaintext");
    out.files = o.files.map((f) => {
      const r = f as Record<string, unknown>;
      if (
        typeof r.blob !== "string" ||
        typeof r.name !== "string" ||
        typeof r.type !== "string" ||
        typeof r.size !== "number" ||
        typeof r.chunks !== "number" ||
        typeof r.key !== "string"
      ) {
        throw new Error("bad plaintext");
      }
      return { blob: r.blob, name: r.name, type: r.type, size: r.size, chunks: r.chunks, key: r.key };
    });
  }
  if (typeof o.next_sentence === "string") out.next_sentence = o.next_sentence;
  if (typeof o.kill === "string") out.kill = o.kill;
  return out;
}

// ----------------------------------------------------------- 6.5 tokens

/** 32 random bytes; the sender makes one per slot. */
export function newKillToken(): Bytes {
  return randomBytes(32);
}

/** base64url SHA-256 of a burn or kill token, as sent in burn_hash / kill_hash (DECISIONS.md D-006). */
export async function tokenHash(token: Uint8Array): Promise<string> {
  return b64uEncode(await sha256(token));
}
