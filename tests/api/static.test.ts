import { describe, expect, it } from "vitest";
// Loaded as raw text by Vite.
import workerSource from "../../worker/index.ts?raw";

describe("worker source rules", () => {
  it("never logs (BRIEF 7.3)", () => {
    expect(workerSource).not.toMatch(/\bconsole\s*\./);
  });
});
