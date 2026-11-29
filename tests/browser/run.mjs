// Runs crypto/vectors.json in real browser engines. Usage: node tests/browser/run.mjs [chromium firefox webkit]
import { build } from "esbuild";
import { chromium, firefox, webkit } from "@playwright/test";
const engines = { chromium, firefox, webkit };
const res = await build({ entryPoints: [new URL("./entry.ts", import.meta.url).pathname], bundle: true, write: false, format: "iife", platform: "browser" });
const code = res.outputFiles[0].text;
let failed = false;
for (const name of process.argv.slice(2).length ? process.argv.slice(2) : ["chromium"]) {
  let browser;
  try { browser = await engines[name].launch(); } catch (e) { console.log(`${name}: SKIPPED (not installed)`); continue; }
  const page = await browser.newPage();
  await page.route("**/*", (r) => r.fulfill({ contentType: "text/html", body: "<!doctype html><title>t</title>" }));
  await page.goto("https://moshi.test/");
  await page.addScriptTag({ content: code });
  const r = await page.evaluate(() => globalThis.runVectors());
  console.log(`${name}: ${r.count} vectors, ${r.fails.length ? "FAILED " + r.fails.join(", ") : "all match"}`);
  if (r.fails.length) failed = true;
  await browser.close();
}
process.exit(failed ? 1 : 0);
