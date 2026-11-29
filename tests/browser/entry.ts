// Bundled by tests/browser/run.mjs and executed in real browsers.
import * as m from "../../crypto/index.ts";
import vectors from "../../crypto/vectors.json";
(globalThis as any).runVectors = async () => {
  const fails: string[] = [];
  for (const v of vectors.sentences) {
    if (m.normaliseSentence(v.input) !== v.normalised) fails.push("normalise " + v.normalised);
    const master = await m.deriveMaster(v.normalised);
    if (m.toHex(master) !== v.master) fails.push("master " + v.normalised);
    const k = await m.deriveSlotKeys(master);
    if (m.b64uEncode(k.locator) !== v.locator) fails.push("locator");
    const env = await m.sealEnvelope(k, v.kind as 1 | 2, new TextEncoder().encode(v.plaintext), { a: m.fromHex(v.nonce_a), b: m.fromHex(v.nonce_b) });
    if (m.b64uEncode(env) !== v.envelope) fails.push("envelope " + v.normalised);
    const o = await m.openEnvelope(k, env);
    if (new TextDecoder().decode(o.plaintext) !== v.plaintext) fails.push("open");
  }
  for (const c of vectors.chunks) {
    const fk = await m.deriveFileKeys(m.fromHex(c.file_key));
    const env = await m.sealChunk(fk, c.index, m.fromHex(c.data), { a: m.fromHex(c.nonce_a), b: m.fromHex(c.nonce_b) });
    if (m.b64uEncode(env) !== c.envelope) fails.push("chunk " + c.index);
  }
  return { count: vectors.sentences.length + vectors.chunks.length, fails };
};
