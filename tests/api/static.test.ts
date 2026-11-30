import { describe, expect, it } from "vitest";
// Loaded as raw text by Vite.
import workerSource from "../../worker/index.ts?raw";
import sharedSource from "../../worker/shared.ts?raw";

describe("worker source rules", () => {
  it("exports only the handler, the Durable Object class and types from the entry module", () => {
    const exported = [...workerSource.matchAll(/^export\s+(?:default|const|let|var|function|async function|class|interface|type)\s*(\w*)/gm)].map(
      (m) => m[0].replace(/\s+/g, " ").trim(),
    );
    expect(exported.sort()).toEqual(["export class Slot", "export class Stats", "export default", "export interface Env"].sort());
  });

  it("never logs (BRIEF 7.3)", () => {
    expect(workerSource).not.toMatch(/\bconsole\s*\./);
    expect(sharedSource).not.toMatch(/\bconsole\s*\./);
  });
});
