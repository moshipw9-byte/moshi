#!/usr/bin/env node
// Post-deploy check: the site, as a real browser receives it, must be byte-for-byte the build.
// Catches anything that rewrites pages on the way out (analytics injection, script loaders,
// email obfuscation) and any served file that differs from dist/client.
//
//   node scripts/check-live.mjs https://example.org
import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

const site = (process.argv[2] ?? "").replace(/\/$/, "");
if (!/^https:\/\//.test(site)) {
  console.error("usage: node scripts/check-live.mjs https://site");
  process.exit(2);
}
const UA = "Mozilla/5.0 (Linux; Android 13; Pixel 5) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Mobile Safari/537.36";
const sha = (b) => createHash("sha256").update(b).digest("hex");

const files = [
  ["/", join("dist/client", "index.html")],
  ["/stats", join("dist/client", "stats.html")],
];
for (const f of readdirSync("dist/client/assets")) files.push([`/assets/${f}`, join("dist/client/assets", f)]);

async function once() {
  const problems = [];
  for (const [path, local] of files) {
    const res = await fetch(site + path, { headers: { "User-Agent": UA, Accept: path === "/" ? "text/html" : "*/*" } });
    const body = Buffer.from(await res.arrayBuffer());
    if (res.status !== 200) problems.push(`${path}: HTTP ${res.status}`);
    else if (sha(body) !== sha(readFileSync(local))) problems.push(`${path}: served bytes differ from the build`);
    if (path === "/" || path === "/stats") {
      const html = body.toString("utf8");
      const foreign = [...html.matchAll(/<(?:script|link)[^>]+(?:src|href)="(https?:)?\/\/[^"]+"/g)].map((m) => m[0]);
      for (const f of foreign) problems.push(`${path}: third-party reference ${f.slice(0, 120)}`);
      const cc = res.headers.get("cache-control");
      if (cc !== "no-store, no-transform") problems.push(`${path}: Cache-Control is ${cc}`);
    }
  }
  return problems;
}

// A new deployment can take a little while to reach every edge location.
for (let attempt = 1; attempt <= 6; attempt++) {
  const problems = await once();
  if (!problems.length) {
    console.log(`OK: ${files.length} files served by ${site} match the build exactly.`);
    process.exit(0);
  }
  console.log(`Attempt ${attempt}:\n  ${problems.join("\n  ")}`);
  if (attempt < 6) await new Promise((r) => setTimeout(r, 15000));
}
console.error("The live site does not match the build.");
process.exit(1);
