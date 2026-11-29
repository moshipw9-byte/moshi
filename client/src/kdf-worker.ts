// Runs Argon2id off the main thread so the page stays responsive (BRIEF 6.2).
// One worker per derivation; the page terminates it afterwards, which releases its 64 MiB.
import { deriveMaster } from "../../crypto/index.ts";

self.onmessage = async (e: MessageEvent<{ normalised: string }>) => {
  try {
    const master = await deriveMaster(e.data.normalised);
    (self as unknown as Worker).postMessage({ master }, [master.buffer]);
  } catch (err) {
    const memory = err instanceof RangeError || /memory/i.test(String(err));
    (self as unknown as Worker).postMessage({ error: memory ? "memory" : "failed" });
  }
};
