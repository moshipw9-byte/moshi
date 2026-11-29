import { deriveSlotKeys, normaliseSentence, wipe, type SlotKeys } from "../../crypto/index.ts";

declare const __KDF_WORKER_URL__: string;

export class KdfError extends Error {
  constructor(public kind: "memory" | "failed") {
    super(kind);
  }
}

/** Sentence -> slot keys. Argon2id runs in a fresh Web Worker; the master key is wiped here. */
export function keysFromSentence(sentence: string): Promise<SlotKeys> {
  const normalised = normaliseSentence(sentence);
  return new Promise((resolve, reject) => {
    let worker: Worker;
    try {
      worker = new Worker(__KDF_WORKER_URL__);
    } catch {
      reject(new KdfError("failed"));
      return;
    }
    const done = () => worker.terminate();
    worker.onmessage = async (e: MessageEvent<{ master?: Uint8Array; error?: "memory" | "failed" }>) => {
      done();
      if (!e.data.master) return reject(new KdfError(e.data.error ?? "failed"));
      const master = e.data.master;
      try {
        resolve(await deriveSlotKeys(master));
      } catch {
        reject(new KdfError("failed"));
      } finally {
        wipe(master);
      }
    };
    worker.onerror = () => {
      done();
      reject(new KdfError("failed"));
    };
    worker.postMessage({ normalised });
  });
}

/** True if WebAssembly can be compiled here (it is off in Tor Browser's Safest mode). */
export function wasmAvailable(): boolean {
  try {
    if (typeof WebAssembly !== "object") return false;
    // The smallest valid module: magic number and version.
    return new WebAssembly.Module(Uint8Array.of(0, 0x61, 0x73, 0x6d, 1, 0, 0, 0)) instanceof WebAssembly.Module;
  } catch {
    return false;
  }
}
