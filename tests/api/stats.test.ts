import { describe, expect, it, vi, afterEach } from "vitest";
import { env } from "cloudflare:workers";
import { runInDurableObject, runDurableObjectAlarm } from "cloudflare:test";
import { b64u, call, postSlot } from "./helpers";
import { isoWeek, roundCount } from "../../worker/shared.ts";

afterEach(() => vi.useRealTimers());

const statsStub = () => env.STATS.get(env.STATS.idFromName("stats"));
async function totals() {
  const rows = await statsStub().report();
  const w = rows.find((r) => r.week === isoWeek(Date.now()));
  return { sent: w?.sent ?? 0, collected: w?.collected ?? 0, expired: w?.expired ?? 0 };
}

async function slotStub(locator: string) {
  const pepper = Uint8Array.from(atob(env.LOCATOR_PEPPER.replace(/-/g, "+").replace(/_/g, "/") + "="), (c) => c.charCodeAt(0));
  const key = await crypto.subtle.importKey("raw", pepper, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const loc = Uint8Array.from(atob(locator.replace(/-/g, "+").replace(/_/g, "/") + "="), (c) => c.charCodeAt(0));
  const id = [...new Uint8Array(await crypto.subtle.sign("HMAC", key, loc))].map((x) => x.toString(16).padStart(2, "0")).join("");
  return env.SLOTS.get(env.SLOTS.idFromName(id));
}

describe("weekly totals", () => {
  it("counts a posted and a collected message, once each", async () => {
    const before = await totals();
    const { fx } = await postSlot();
    expect(await totals()).toEqual({ ...before, sent: before.sent + 1 });
    await call(`/v1/slots/${fx.locator}`);
    await call(`/v1/slots/${fx.locator}`); // a second GET is a 404 and counts nothing
    expect(await totals()).toEqual({ ...before, sent: before.sent + 1, collected: before.collected + 1 });
  });

  it("counts a message that expires unread, but not one that was burned or killed", async () => {
    const before = await totals();
    const t0 = Date.now();
    const a = await postSlot({ ttl: 600 });
    const b = await postSlot({ ttl: 600 });
    await call(`/v1/slots/${b.fx.locator}/kill`, { method: "POST", body: JSON.stringify({ kill: b64u(b.fx.kill) }) });
    vi.useFakeTimers({ now: t0 + 601_000, toFake: ["Date"] });
    expect(await runDurableObjectAlarm(await slotStub(a.fx.locator))).toBe(true);
    vi.useRealTimers();
    const after = await totals();
    expect(after.sent).toBe(before.sent + 2);
    expect(after.expired).toBe(before.expired + 1);
  });

  it("stores only week labels and three numbers", async () => {
    await postSlot();
    const schema = await runInDurableObject(statsStub(), (_i, s) =>
      s.storage.sql.exec("SELECT name, sql FROM sqlite_master WHERE type='table' AND name NOT LIKE '_cf_%'").toArray(),
    );
    expect(schema.map((t: any) => t.name)).toEqual(["weekly"]);
    const cols = await runInDurableObject(statsStub(), (_i, s) => s.storage.sql.exec("PRAGMA table_info(weekly)").toArray());
    expect(cols.map((c: any) => c.name)).toEqual(["week", "sent", "collected", "expired"]);
  });

  it("publishes rounded figures, hiding anything below 10", async () => {
    expect(roundCount(0)).toBeNull();
    expect(roundCount(9)).toBeNull();
    expect(roundCount(10)).toBe(10);
    expect(roundCount(14)).toBe(10);
    expect(roundCount(15)).toBe(20);
    expect(roundCount(412)).toBe(410);
    const r = await call("/v1/stats");
    expect(r.status).toBe(200);
    const body = (await r.json()) as { rounded_to: number; weeks: { week: string; sent: number | null }[] };
    expect(body.rounded_to).toBe(10);
    for (const w of body.weeks) {
      expect(w.week).toMatch(/^\d{4}-W\d{2}$/);
      for (const v of [w.sent]) expect(v === null || v % 10 === 0).toBe(true);
    }
  });

  it("names ISO weeks correctly", () => {
    expect(isoWeek(Date.UTC(2026, 10, 30))).toBe("2026-W49");
    expect(isoWeek(Date.UTC(2026, 0, 1))).toBe("2026-W01");
    expect(isoWeek(Date.UTC(2027, 0, 1))).toBe("2026-W53");
    expect(isoWeek(Date.UTC(2024, 11, 30))).toBe("2025-W01");
  });
});
