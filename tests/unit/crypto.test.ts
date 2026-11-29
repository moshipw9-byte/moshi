import { describe, expect, it } from "vitest";
import * as m from "../../crypto/index.ts";
import vectors from "../../crypto/vectors.json" with { type: "json" };

const fromHex = m.fromHex;

describe("test vectors", () => {
  it("salt is SHA-256('moshi/v1/argon2id')[0..16]", async () => {
    expect(m.toHex(await m.argon2Salt())).toBe(vectors.salt);
  });

  for (const v of vectors.sentences) {
    it(`derives and seals: ${JSON.stringify(v.input).slice(0, 40)}`, async () => {
      expect(m.normaliseSentence(v.input)).toBe(v.normalised);
      const master = await m.deriveMaster(v.normalised);
      expect(m.toHex(master)).toBe(v.master);
      const keys = await m.deriveSlotKeys(master);
      expect(m.b64uEncode(keys.locator)).toBe(v.locator);
      expect(m.toHex(keys.keyA)).toBe(v.key_a);
      expect(m.toHex(keys.burn)).toBe(v.burn);
      expect(m.toHex(await m.hkdf32(master, m.INFO.aesgcm))).toBe(v.key_b);
      expect(await m.tokenHash(keys.burn)).toBe(v.burn_hash);
      // keyB is non-extractable, yet must reproduce the vector envelope.
      expect(keys.keyB.extractable).toBe(false);
      const pt = new TextEncoder().encode(v.plaintext);
      const env = await m.sealEnvelope(keys, v.kind as 1 | 2, pt, { a: fromHex(v.nonce_a), b: fromHex(v.nonce_b) });
      expect(m.b64uEncode(env)).toBe(v.envelope);
      const opened = await m.openEnvelope(keys, m.b64uDecode(v.envelope));
      expect(opened.kind).toBe(v.kind);
      expect(new TextDecoder().decode(opened.plaintext)).toBe(v.plaintext);
      expect(m.decodePlaintext(opened.plaintext)).toEqual(JSON.parse(v.plaintext));
    });
  }

  for (const c of vectors.chunks) {
    it(`file chunk ${c.index}`, async () => {
      const fk = await m.deriveFileKeys(fromHex(c.file_key));
      expect(m.toHex(fk.keyA)).toBe(c.key_a);
      const env = await m.sealChunk(fk, c.index, fromHex(c.data), { a: fromHex(c.nonce_a), b: fromHex(c.nonce_b) });
      expect(m.b64uEncode(env)).toBe(c.envelope);
      expect(m.toHex(await m.openChunk(fk, c.index, env))).toBe(c.data);
    });
  }
});

describe("normalisation (6.1)", () => {
  const n = m.normaliseSentence;
  it("ignores case and extra whitespace", () => {
    expect(n("  Hello\t\tWORLD \n again ")).toBe("hello world again");
  });
  it("treats non-breaking, ideographic and other Unicode spaces as spaces", () => {
    expect(n("a b　c d e")).toBe("a b c d e");
  });
  it("folds full-width characters (NFKC)", () => {
    expect(n("ＡＢＣ　１２３")).toBe("abc 123");
  });
  it("keeps punctuation, accents and word order", () => {
    expect(n("Café, s'il vous plaît!")).toBe("café, s'il vous plaît!");
    expect(n("cafe")).not.toBe(n("café"));
    expect(n("one two")).not.toBe(n("two one"));
  });
  it("composes decomposed accents (NFKC)", () => {
    expect(n("Café")).toBe("café");
  });
  it("handles Kiswahili", () => {
    expect(n(" Habari  YAKO Rafiki ")).toBe("habari yako rafiki");
  });
  it("handles Arabic, including presentation forms", () => {
    expect(n("مرحبا  بك")).toBe("مرحبا بك");
    // U+FEFB ARABIC LIGATURE LAM WITH ALEF ISOLATED FORM -> lam + alef
    expect(n("ﻻ")).toBe("لا");
  });
  it("lower-cases without locale (Turkish dotted I stays standard)", () => {
    expect(n("I")).toBe("i");
    expect(n("İ")).toBe("i̇");
  });
});

describe("envelope", () => {
  async function keys() {
    const master = m.randomBytes(32);
    return m.deriveSlotKeys(master);
  }
  const pt = new TextEncoder().encode('{"v":1,"text":"hi"}');

  it("has the documented layout and padding buckets", async () => {
    const k = await keys();
    const env = await m.sealEnvelope(k, m.KIND_MESSAGE, pt);
    expect(m.ENVELOPE_OVERHEAD).toBe(69);
    expect(env[0]).toBe(2);
    expect(env.length).toBe(4096 + m.ENVELOPE_OVERHEAD);
    const big = await m.sealEnvelope(k, m.KIND_MESSAGE, new Uint8Array(5000));
    expect(big.length).toBe(16384 + m.ENVELOPE_OVERHEAD);
    await expect(m.sealEnvelope(k, m.KIND_MESSAGE, new Uint8Array(m.MAX_PLAINTEXT_BYTES + 1))).rejects.toThrow();
    expect((await m.sealEnvelope(k, m.KIND_MESSAGE, new Uint8Array(m.MAX_PLAINTEXT_BYTES))).length).toBe(65536 + m.ENVELOPE_OVERHEAD);
  });

  it("uses fresh nonces each time", async () => {
    const k = await keys();
    const a = await m.sealEnvelope(k, m.KIND_MESSAGE, pt);
    const b = await m.sealEnvelope(k, m.KIND_MESSAGE, pt);
    expect(m.toHex(a.slice(1, 37))).not.toBe(m.toHex(b.slice(1, 37)));
  });

  it("rejects tampering anywhere, including the header", async () => {
    const k = await keys();
    const env = await m.sealEnvelope(k, m.KIND_MESSAGE, pt);
    for (const pos of [1, 5, 30, 40, env.length - 1]) {
      const t = env.slice();
      t[pos] = t[pos]! ^ 1;
      await expect(m.openEnvelope(k, t)).rejects.toThrow();
    }
    await expect(m.openEnvelope(k, env.slice(0, 50))).rejects.toThrow();
    const v2 = env.slice();
    v2[0] = 1;
    await expect(m.openEnvelope(k, v2)).rejects.toThrow("unsupported version");
  });

  it("hides the kind: message and decoy envelopes look alike", async () => {
    const k = await keys();
    const msg = await m.sealEnvelope(k, m.KIND_MESSAGE, pt);
    const decoy = await m.sealEnvelope(k, m.KIND_DECOY, pt);
    expect(msg.length).toBe(decoy.length);
    expect(msg[0]).toBe(decoy[0]);
    expect((await m.openEnvelope(k, msg)).kind).toBe(m.KIND_MESSAGE);
    expect((await m.openEnvelope(k, decoy)).kind).toBe(m.KIND_DECOY);
  });

  it("does not accept a chunk as a message envelope, or the reverse", async () => {
    const fileKey = m.randomBytes(32);
    const fk = await m.deriveFileKeys(fileKey);
    const chunk = await m.sealChunk(fk, 0, new Uint8Array(10));
    await expect(m.openEnvelope(fk, chunk)).rejects.toThrow();
    const env = await m.sealEnvelope(fk, m.KIND_MESSAGE, pt);
    await expect(m.openChunk(fk, 0, env)).rejects.toThrow();
  });

  it("rejects a wrong key", async () => {
    const env = await m.sealEnvelope(await keys(), m.KIND_MESSAGE, pt);
    await expect(m.openEnvelope(await keys(), env)).rejects.toThrow();
  });

  it("binds chunks to their index", async () => {
    const fk = await m.deriveFileKeys(m.randomBytes(32));
    const c = await m.sealChunk(fk, 2, new Uint8Array(100));
    await expect(m.openChunk(fk, 3, c)).rejects.toThrow();
    expect((await m.openChunk(fk, 2, c)).length).toBe(100);
  });

  it("pads a full chunk to exactly 1 MiB", async () => {
    const fk = await m.deriveFileKeys(m.randomBytes(32));
    const c = await m.sealChunk(fk, 0, new Uint8Array(m.CHUNK_DATA_BYTES));
    expect(c.length).toBe(1048576 + m.ENVELOPE_OVERHEAD);
    await expect(m.sealChunk(fk, 0, new Uint8Array(m.CHUNK_DATA_BYTES + 1))).rejects.toThrow();
  });
});

describe("padding", () => {
  it("rejects non-zero padding and bad lengths", () => {
    const p = m.pad(new Uint8Array([1, 2, 3]));
    expect(Array.from(m.unpad(p))).toEqual([1, 2, 3]);
    const bad = p.slice();
    bad[100] = 1;
    expect(() => m.unpad(bad)).toThrow();
    const long = p.slice();
    new DataView(long.buffer).setUint32(0, 5000);
    expect(() => m.unpad(long)).toThrow();
    const withKind = m.pad(new Uint8Array([9]), m.MESSAGE_BUCKETS, Uint8Array.of(2));
    expect(withKind[0]).toBe(2);
    expect(Array.from(m.unpad(withKind, m.MESSAGE_BUCKETS, 1))).toEqual([9]);
    expect(() => m.unpad(long)).toThrow();
    expect(() => m.unpad(new Uint8Array(100))).toThrow();
  });
});

describe("base64url", () => {
  it("round-trips all lengths", () => {
    for (let n = 0; n < 70; n++) {
      const b = m.randomBytes(n);
      const s = m.b64uEncode(b);
      expect(s).toMatch(/^[A-Za-z0-9_-]*$/);
      expect(s).toBe(Buffer.from(b).toString("base64url"));
      expect(Array.from(m.b64uDecode(s))).toEqual(Array.from(b));
    }
  });
  it("is strict", () => {
    for (const s of ["a", "ab==", "a+b/", "ab c", "AB"]) expect(() => m.b64uDecode(s)).toThrow();
  });
});

describe("plaintext", () => {
  it("drops empty optional fields and validates", () => {
    const bytes = m.encodePlaintext({ v: 1, text: "x", files: [], next_sentence: "" });
    expect(new TextDecoder().decode(bytes)).toBe('{"v":1,"text":"x"}');
    expect(() => m.decodePlaintext(new TextEncoder().encode('{"v":2,"text":"x"}'))).toThrow();
    expect(() => m.decodePlaintext(new TextEncoder().encode('{"v":1}'))).toThrow();
  });
});

describe("hygiene", () => {
  it("wipe zeroes buffers", () => {
    const b = m.randomBytes(32);
    m.wipe(b, undefined);
    expect(b.every((x) => x === 0)).toBe(true);
  });
});
