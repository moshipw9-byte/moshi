import { describe, expect, it, vi, afterEach } from "vitest";
import { env } from "cloudflare:workers";
import { runInDurableObject, runDurableObjectAlarm } from "cloudflare:test";
import { b64u, call, postSlot } from "./helpers";
import { isoWeek } from "../../worker/shared.ts";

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
    await expect.poll(totals).toEqual({ ...before, sent: before.sent + 1 });
    await call(`/v1/slots/${fx.locator}`);
    await call(`/v1/slots/${fx.locator}`); // a second GET is a 404 and counts nothing
    await expect.poll(totals).toEqual({ ...before, sent: before.sent + 1, collected: before.collected + 1 });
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
    await expect.poll(totals).toEqual({ ...before, sent: before.sent + 2, expired: before.expired + 1 });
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

  it("is private: without the owner's key it answers exactly like an unknown path", async () => {
    await postSlot();
    const snap = async (r: Response) => ({
      status: r.status,
      body: await r.text(),
      headers: [...r.headers].filter(([k]) => k !== "date").sort(),
    });
    const unknown = await snap(await call("/v1/no-such-thing"));
    for (const auth of [undefined, "Bearer wrong-key-wrong-key-wrong-key-wrong-key", "test-stats-key-test-stats-key-test-stats-key", "Bearer "]) {
      const r = await call("/v1/stats", auth ? { headers: { Authorization: auth } } : {});
      expect(await snap(r)).toEqual(unknown);
    }
  });

  it("gives the owner the exact weekly figures with the key", async () => {
    const before = await totals();
    await postSlot();
    await expect.poll(async () => (await totals()).sent).toBe(before.sent + 1);
    const r = await call("/v1/stats", { headers: { Authorization: `Bearer ${env.STATS_KEY}` } });
    expect(r.status).toBe(200);
    const body = (await r.json()) as { weeks: { week: string; sent: number; collected: number; expired: number }[] };
    const w = body.weeks.find((x) => x.week === isoWeek(Date.now()))!;
    expect(w.sent).toBe(before.sent + 1);
    expect(Object.keys(w).sort()).toEqual(["collected", "expired", "sent", "week"]);
  });

  it("names ISO weeks correctly", () => {
    expect(isoWeek(Date.UTC(2026, 10, 30))).toBe("2026-W49");
    expect(isoWeek(Date.UTC(2026, 0, 1))).toBe("2026-W01");
    expect(isoWeek(Date.UTC(2027, 0, 1))).toBe("2026-W53");
    expect(isoWeek(Date.UTC(2024, 11, 30))).toBe("2025-W01");
  });
});
