#!/usr/bin/env node
// Builds the static client into dist/client.
//  - hashed, immutable asset names under /assets/
//  - integrity (SHA-384) on every script and stylesheet in index.html (BRIEF 7.5)
//  - size budgets enforced (BRIEF 5, 10; DECISIONS.md D-022)
//
// Options (environment):
//   MOSHI_API_ORIGIN  origin the client calls; empty = same origin (default)
//   MOSHI_ONION       onion address shown on the Safety screen; empty until it exists
import { build } from "esbuild";
import { createHash } from "node:crypto";
import { gzipSync } from "node:zlib";
import { mkdirSync, readFileSync, rmSync, writeFileSync, readdirSync, statSync } from "node:fs";
import { join, basename } from "node:path";

const OUT = "dist/client";
const ASSETS = join(OUT, "assets");
const API_ORIGIN = process.env.MOSHI_API_ORIGIN ?? "";
const ONION = process.env.MOSHI_ONION ?? "";

const BUDGET_CORE_GZ = 150 * 1024;
const BUDGET_FIRST_LOAD_GZ = 400 * 1024;

rmSync(OUT, { recursive: true, force: true });
mkdirSync(ASSETS, { recursive: true });

const common = {
  bundle: true,
  minify: true,
  legalComments: "external",
  target: ["chrome100", "firefox102", "safari16"],
  logLevel: "warning",
  // Never ship source maps: they would expose nothing secret, but keep the bundle minimal.
  sourcemap: false,
  charset: "utf8",
};

// 1. The Argon2id worker (contains the WebAssembly).
const kdf = await build({
  ...common,
  entryPoints: { kdf: "client/src/kdf-worker.ts" },
  outdir: ASSETS,
  entryNames: "[name].[hash]",
  format: "iife",
  metafile: true,
});
const kdfFile = basename(Object.keys(kdf.metafile.outputs).find((f) => f.endsWith(".js")));

// 2. The app, with lazily loaded chunks for the word list, block list and strength estimator.
const app = await build({
  ...common,
  entryPoints: { app: "client/src/main.ts", stats: "client/src/stats.ts" },
  outdir: ASSETS,
  entryNames: "[name].[hash]",
  chunkNames: "chunk.[hash]",
  format: "esm",
  splitting: true,
  loader: { ".txt": "text" },
  define: {
    __KDF_WORKER_SRC__: JSON.stringify(readFileSync(join(ASSETS, kdfFile), "utf8")),
    __API_ORIGIN__: JSON.stringify(API_ORIGIN),
    __ONION__: JSON.stringify(ONION),
  },
  metafile: true,
});

// 3. Styles and fonts.
const css = await build({
  ...common,
  entryPoints: { styles: "client/styles.css" },
  outdir: ASSETS,
  entryNames: "[name].[hash]",
  assetNames: "[name].[hash]",
  loader: { ".woff2": "file" },
  metafile: true,
});

const outputs = { ...app.metafile.outputs, ...css.metafile.outputs, ...kdf.metafile.outputs };
const appJs = Object.entries(app.metafile.outputs).find(([, o]) => o.entryPoint === "client/src/main.ts")[0];
const statsJs = Object.entries(app.metafile.outputs).find(([, o]) => o.entryPoint === "client/src/stats.ts")[0];
const stylesCss = Object.keys(css.metafile.outputs).find((f) => f.endsWith(".css"));

const sri = (file) => "sha384-" + createHash("sha384").update(readFileSync(file)).digest("base64");
const url = (file) => "/assets/" + basename(file);

/** Fill a page template with its stylesheet and script, both with integrity (BRIEF 7.5). */
function page(template, script, out) {
  let html = readFileSync(template, "utf8");
  html = html.replace("<!--STYLES-->", `<link rel="stylesheet" href="${url(stylesCss)}" integrity="${sri(stylesCss)}">`);
  html = html.replace("<!--SCRIPTS-->", `<script type="module" src="${url(script)}" integrity="${sri(script)}"></script>`);
  if (/<!--(STYLES|SCRIPTS)-->/.test(html)) throw new Error(`placeholder left in ${template}`);
  writeFileSync(join(OUT, out), html);
}
page("client/index.html", appJs, "index.html");
// The public weekly totals page (DECISIONS.md D-056).
page("client/stats.html", statsJs, "stats.html");

// Licences for bundled third-party code and fonts travel with the build.
for (const dir of ["client/fonts", "client/icons"]) {
  for (const f of readdirSync(dir).filter((f) => f.startsWith("LICENSE"))) {
    writeFileSync(join(ASSETS, f), readFileSync(join(dir, f)));
  }
}

// ------------------------------------------------------------------ budgets
const gz = (file) => gzipSync(readFileSync(file), { level: 9 }).length;
const kb = (n) => (n / 1024).toFixed(1) + " KB";

// Core: the app entry, every chunk it imports statically, and the stylesheet.
const core = new Set([appJs, stylesCss]);
const walk = (f) => {
  for (const imp of outputs[f]?.imports ?? []) {
    if (imp.kind === "import-statement" && !core.has(imp.path)) {
      core.add(imp.path);
      walk(imp.path);
    }
  }
};
walk(appJs);
const coreGz = [...core].reduce((n, f) => n + gz(f), 0);

// First load: index.html, the core, the fonts the home screen uses, and the Argon2 worker.
const homeFonts = readdirSync(ASSETS).filter((f) => /^(fraunces-latin-600|figtree-latin-(400|500|700))\./.test(f));
const firstLoad =
  gz(join(OUT, "index.html")) + coreGz + homeFonts.reduce((n, f) => n + statSync(join(ASSETS, f)).size, 0) + gz(join(ASSETS, kdfFile));

const lazy = Object.keys(app.metafile.outputs).filter((f) => f.endsWith(".js") && !core.has(f));
const report = {
  core_js_css_gz: coreGz,
  first_load_gz: firstLoad,
  kdf_worker_gz: gz(join(ASSETS, kdfFile)),
  lazy_chunks_gz: Object.fromEntries(lazy.map((f) => [basename(f), gz(f)])),
};
writeFileSync("dist/size-report.json", JSON.stringify(report, null, 2) + "\n");

console.log(`core JS+CSS      ${kb(coreGz)} (budget ${kb(BUDGET_CORE_GZ)})`);
console.log(`first load       ${kb(firstLoad)} (budget ${kb(BUDGET_FIRST_LOAD_GZ)})`);
console.log(`argon2 worker    ${kb(report.kdf_worker_gz)}`);
for (const [f, n] of Object.entries(report.lazy_chunks_gz)) console.log(`lazy ${f.padEnd(24)} ${kb(n)}`);

if (coreGz > BUDGET_CORE_GZ || firstLoad > BUDGET_FIRST_LOAD_GZ) {
  console.error("Size budget exceeded.");
  process.exit(1);
}
