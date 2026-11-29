#!/usr/bin/env node
// Creates and rotates Moshi's Worker secrets without ever displaying or storing them.
// Values come from the operating system's CSPRNG and go straight to `wrangler secret put` on stdin.
//
//   node scripts/secrets.mjs init               LOCATOR_PEPPER and the first WRAP_KEY_<today>
//   node scripts/secrets.mjs rotate             add WRAP_KEY_<today>; it becomes current
//   node scripts/secrets.mjs retire <yyyymmdd>  delete WRAP_KEY_<yyyymmdd> (only when safe)
//   node scripts/secrets.mjs status             list key names and what is due
//
// Needs CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID in the environment.
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";

const DAY = 86400000;
const ROTATE_DAYS = 30;
const RETIRE_AFTER_DAYS = 31;

function wrangler(args, input, interactive = false) {
  const r = spawnSync("npx", ["wrangler", ...args], {
    input,
    encoding: "utf8",
    env: { ...process.env, WRANGLER_SEND_METRICS: "false" },
    stdio: interactive ? "inherit" : [input === undefined ? "inherit" : "pipe", "pipe", "pipe"],
  });
  if (r.status !== 0) {
    // wrangler's error output never contains the secret value (it is only on stdin).
    process.stderr.write((interactive ? "" : r.stderr || r.stdout) || "wrangler failed\n");
    process.exit(1);
  }
  return r.stdout;
}

function listNames() {
  const out = wrangler(["secret", "list", "--format", "json"]);
  const start = out.indexOf("[");
  return JSON.parse(out.slice(start)).map((s) => s.name);
}

function put(name) {
  const value = randomBytes(32).toString("base64url");
  wrangler(["secret", "put", name], value);
  console.log(`created ${name}`);
}

const today = () => new Date().toISOString().slice(0, 10).replace(/-/g, "");
const toDate = (k) => new Date(`${k.slice(0, 4)}-${k.slice(4, 6)}-${k.slice(6, 8)}T00:00:00Z`);
const wrapKids = (names) => names.map((n) => /^WRAP_KEY_(\d{8})$/.exec(n)?.[1]).filter(Boolean).sort();

const [cmd, arg] = process.argv.slice(2);
const names = listNames();
const kids = wrapKids(names);

if (cmd === "init") {
  if (names.includes("LOCATOR_PEPPER")) {
    console.error("LOCATOR_PEPPER already exists. Changing it makes every stored message unreachable; refusing.");
    process.exit(1);
  }
  put("LOCATOR_PEPPER");
  if (!kids.length) put(`WRAP_KEY_${today()}`);
} else if (cmd === "rotate") {
  const kid = today();
  if (kids.includes(kid)) {
    console.error(`WRAP_KEY_${kid} already exists.`);
    process.exit(1);
  }
  put(`WRAP_KEY_${kid}`);
} else if (cmd === "retire") {
  if (!/^\d{8}$/.test(arg ?? "") || !kids.includes(arg)) {
    console.error("usage: retire <yyyymmdd> (an existing WRAP_KEY_ date)");
    process.exit(1);
  }
  const next = kids.find((k) => k > arg);
  if (!next) {
    console.error("This is the current key. Rotate first.");
    process.exit(1);
  }
  const safeFrom = toDate(next).getTime() + RETIRE_AFTER_DAYS * DAY;
  if (Date.now() < safeFrom) {
    console.error(`Too early: messages wrapped under ${arg} may still exist until ${new Date(safeFrom).toISOString().slice(0, 10)}.`);
    process.exit(1);
  }
  wrangler(["secret", "delete", `WRAP_KEY_${arg}`], undefined, true); // wrangler asks for confirmation
  console.log(`deleted WRAP_KEY_${arg}`);
} else if (cmd === "status") {
  console.log(`LOCATOR_PEPPER: ${names.includes("LOCATOR_PEPPER") ? "present" : "MISSING"}`);
  kids.forEach((k, i) => {
    const next = kids[i + 1];
    const note = !next
      ? `current; rotate on or after ${new Date(toDate(k).getTime() + ROTATE_DAYS * DAY).toISOString().slice(0, 10)}`
      : `retired; delete on or after ${new Date(toDate(next).getTime() + RETIRE_AFTER_DAYS * DAY).toISOString().slice(0, 10)}`;
    console.log(`WRAP_KEY_${k}: ${note}`);
  });
} else {
  console.error("usage: node scripts/secrets.mjs init | rotate | retire <yyyymmdd> | status");
  process.exit(1);
}
