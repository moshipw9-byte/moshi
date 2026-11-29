// Generates crypto/vectors.json. Run: npm run vectors
// The output is checked independently by tests/unit/verify_vectors.py (libsodium + pyca/cryptography).
import { writeFileSync } from "node:fs";
import * as m from "./index.ts";

const cases: { input: string; kind: 1 | 2; plaintext: m.Plaintext }[] = [
  {
    input: "  Correct HORSE\tbattery  staple river cloud lantern ",
    kind: 1,
    plaintext: { v: 1, text: "Meet at the usual place on Thursday." },
  },
  {
    input: "ＦＵＬＬ　ｗｉｄｔｈ letters become plain ones here",
    kind: 1,
    plaintext: { v: 1, text: "Full width input.", next_sentence: "seven new words for the next message here" },
  },
  {
    input: "Habari za asubuhi rafiki yangu mpendwa sana leo",
    kind: 2,
    plaintext: { v: 1, text: "Usisahau kununua mkate.", kill: m.b64uEncode(new Uint8Array(32).fill(7)) },
  },
  {
    input: "مرحبا   بك يا صديقي العزيز في هذا اليوم الجميل",
    kind: 1,
    plaintext: { v: 1, text: "رسالة قصيرة" },
  },
  {
    input: "Émile a vu l'Île-de-France sous la pluie hier",
    kind: 1,
    plaintext: {
      v: 1,
      text: "x".repeat(2000),
      files: [{ blob: "AAAAAAAAAAAAAAAAAAAAAA", name: "a.pdf", type: "application/pdf", size: 12345, chunks: 1, key: m.b64uEncode(new Uint8Array(32).fill(1)) }],
    },
  },
];

const hex = m.toHex;
const fixedNonce = (n: number, seed: number) => Uint8Array.from({ length: n }, (_, i) => (seed + i * 7) & 0xff);

const out: any = {
  protocol: 2,
  salt: hex(await m.argon2Salt()),
  argon2id: m.ARGON2,
  sentences: [],
  chunks: [],
};

let seed = 1;
for (const c of cases) {
  const normalised = m.normaliseSentence(c.input);
  const master = await m.deriveMaster(normalised);
  const keys = await m.deriveSlotKeys(master);
  const keyBHex = hex(await m.hkdf32(master, m.INFO.aesgcm));
  const pt = m.encodePlaintext(c.plaintext);
  const nonces = { a: fixedNonce(24, seed), b: fixedNonce(12, seed + 100) };
  const env = await m.sealEnvelope(keys, c.kind, pt, nonces);
  out.sentences.push({
    input: c.input,
    normalised,
    master: hex(master),
    locator: m.b64uEncode(keys.locator),
    key_a: hex(keys.keyA),
    key_b: keyBHex,
    burn: hex(keys.burn),
    burn_hash: await m.tokenHash(keys.burn),
    kind: c.kind,
    plaintext: new TextDecoder().decode(pt),
    padded_length: m.pad(pt, m.MESSAGE_BUCKETS, Uint8Array.of(c.kind)).length,
    nonce_a: hex(nonces.a),
    nonce_b: hex(nonces.b),
    envelope: m.b64uEncode(env),
  });
  seed += 13;
}

for (const [i, len] of [[0, 10], [3, 5000]] as const) {
  const fileKey = fixedNonce(32, 200 + i);
  const data = fixedNonce(len, 50 + i);
  const fk = await m.deriveFileKeys(fileKey);
  const nonces = { a: fixedNonce(24, 90 + i), b: fixedNonce(12, 30 + i) };
  const env = await m.sealChunk(fk, i, data, nonces);
  out.chunks.push({
    file_key: hex(fileKey),
    key_a: hex(fk.keyA),
    key_b: hex(await m.hkdf32(fileKey, m.INFO.fileAesgcm)),
    index: i,
    data: hex(data),
    nonce_a: hex(nonces.a),
    nonce_b: hex(nonces.b),
    envelope: m.b64uEncode(env),
  });
}

writeFileSync(new URL("./vectors.json", import.meta.url), JSON.stringify(out, null, 2) + "\n");
console.log("wrote crypto/vectors.json");
