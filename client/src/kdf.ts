import { deriveSlotKeys, normaliseSentence, wipe, type SlotKeys } from "../../crypto/index.ts";

/**
 * The Argon2id worker's code is built into the main bundle and started from a blob: URL
 * (CSP: worker-src 'self' blob:). A page that stays open across a deployment therefore never
 * depends on a worker file that the new deployment has removed (DECISIONS.md D-058).
 */
declare const __KDF_WORKER_SRC__: string;

let workerUrl: string | undefined;
function kdfWorkerUrl(): string {
  workerUrl ??= URL.createObjectURL(new Blob([__KDF_WORKER_SRC__], { type: "text/javascript" }));
  return workerUrl;
}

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
      worker = new Worker(kdfWorkerUrl());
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
