// Constants and helpers shared by the Worker and its tests.
// Kept out of worker/index.ts because the runtime allows only handlers as exports of the entry module.
import type { Env } from "./index.ts";

export const TTLS = [600, 3600, 86400, 604800, 2592000] as const;
export const LOCK_MS = 10 * 60 * 1000;

export const SECURITY_HEADERS: Record<string, string> = {
  "Content-Security-Policy":
    "default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self'; font-src 'self'; img-src 'self' blob: data:; connect-src 'self'; worker-src 'self' blob:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  "Referrer-Policy": "no-referrer",
  "Permissions-Policy": "camera=(), microphone=(), geolocation=(), interest-cohort=()",
  "Cross-Origin-Opener-Policy": "same-origin",
  "Cross-Origin-Resource-Policy": "same-origin",
  "Strict-Transport-Security": "max-age=63072000; includeSubDomains; preload",
  "X-Content-Type-Options": "nosniff",
  // no-transform: asks Cloudflare and any other intermediary not to rewrite responses
  // (for example by injecting an analytics script). See DECISIONS.md D-040.
  "Cache-Control": "no-store, no-transform",
};

export interface WrapKeys {
  current: string;
  keys: Record<string, string>;
}

const WRAP_KEY_NAME = /^WRAP_KEY_(\d{8})$/;

/** Collect WRAP_KEY_<yyyymmdd> secrets. The highest date is the current key. */
export function wrapKeysFromEnv(env: Env): WrapKeys {
  const keys: Record<string, string> = {};
  for (const [name, value] of Object.entries(env)) {
    const m = WRAP_KEY_NAME.exec(name);
    if (m && typeof value === "string") keys[m[1]!] = value;
  }
  const kids = Object.keys(keys).sort();
  if (!kids.length) throw new Error("no wrap keys configured");
  return { current: kids[kids.length - 1]!, keys };
}


// ------------------------------------------------------------- weekly totals (DECISIONS.md D-056)

export type StatField = "sent" | "collected" | "expired";
export const STATS_WEEKS = 52;

/** ISO 8601 week of a UTC timestamp, as "YYYY-Www" (sorts correctly as text). */
export function isoWeek(ms: number): string {
  const d = new Date(ms);
  const t = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
  const dayNum = t.getUTCDay() || 7; // Monday = 1 ... Sunday = 7
  t.setUTCDate(t.getUTCDate() + 4 - dayNum); // the Thursday of this week decides the year
  const yearStart = Date.UTC(t.getUTCFullYear(), 0, 1);
  const week = Math.ceil(((t.getTime() - yearStart) / 86400000 + 1) / 7);
  return `${t.getUTCFullYear()}-W${String(week).padStart(2, "0")}`;
}

/** Public figures: below 10 becomes null ("fewer than 10"); everything else is rounded to the nearest 10. */
export function roundCount(n: number): number | null {
  return n < 10 ? null : Math.round(n / 10) * 10;
}
