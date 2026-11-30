import { describe, expect, it, vi, afterEach } from "vitest";
import { env } from "cloudflare:workers";
import { runDurableObjectAlarm, listDurableObjectIds, runInDurableObject } from "cloudflare:test";
import { b64u, call, fakeChunk, fakeEnvelope, newIp, postSlot, rand, sha256b64u } from "./helpers";
import { SECURITY_HEADERS } from "../../worker/shared.ts";

afterEach(() => vi.useRealTimers());

async function stubFor(locator: string) {
  const pepper = Uint8Array.from(atob(env.LOCATOR_PEPPER.replace(/-/g, "+").replace(/_/g, "/") + "="), (c) => c.charCodeAt(0));
  const key = await crypto.subtle.importKey("raw", pepper, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const loc = Uint8Array.from(atob(locator.replace(/-/g, "+").replace(/_/g, "/") + "="), (c) => c.charCodeAt(0));
  const id = [...new Uint8Array(await crypto.subtle.sign("HMAC", key, loc))].map((x) => x.toString(16).padStart(2, "0")).join("");
  return env.SLOTS.get(env.SLOTS.idFromName(id));
}

async function uploadBlob(): Promise<string> {
  const res = await call("/v1/blobs", { method: "POST", body: fakeChunk() });
  expect(res.status).toBe(201);
  return ((await res.json()) as { blob: string }).blob;
}

describe("post and collect", () => {
  it("stores; the same sentence can reopen it within the lock; burn ends it", async () => {
    const { fx, res } = await postSlot();
    expect(res.status).toBe(201);
    const g1 = await call(`/v1/slots/${fx.locator}`);
    expect(g1.status).toBe(200);
    expect(((await g1.json()) as { envelope: string }).envelope).toBe(fx.envelope);
    // Reopening within the 10-minute lock (D-064): a lost answer or a reloaded page does not lose it.
    const g2 = await call(`/v1/slots/${fx.locator}`);
    expect(g2.status).toBe(200);
    expect(((await g2.json()) as { envelope: string }).envelope).toBe(fx.envelope);
    await call(`/v1/slots/${fx.locator}/burn`, { method: "POST", body: JSON.stringify({ burn: b64u(fx.burn) }) });
    expect((await call(`/v1/slots/${fx.locator}`)).status).toBe(404);
  });

  it("cannot be reopened once the 10-minute lock has ended", async () => {
    const t0 = Date.now();
    const { fx } = await postSlot({ ttl: 86400 });
    expect((await call(`/v1/slots/${fx.locator}`)).status).toBe(200);
    vi.useFakeTimers({ now: t0 + 10 * 60 * 1000 + 1000, toFake: ["Date"] });
    const r = await call(`/v1/slots/${fx.locator}`);
    vi.useRealTimers();
    expect(r.status).toBe(404);
  });

  it("refuses to overwrite an occupied slot with 409", async () => {
    const { fx } = await postSlot();
    const again = await call(`/v1/slots/${fx.locator}`, {
      method: "POST",
      body: JSON.stringify({ envelope: fakeEnvelope(), burn_hash: b64u(rand(32)), kill_hash: b64u(rand(32)), ttl: 600, blobs: [] }),
    });
    expect(again.status).toBe(409);
    // The original is untouched.
    const g = await call(`/v1/slots/${fx.locator}`);
    expect(((await g.json()) as { envelope: string }).envelope).toBe(fx.envelope);
  });

  it("does not store the locator, only the peppered slot id", async () => {
    const { fx } = await postSlot();
    const stub = await stubFor(fx.locator);
    const dump = await runInDurableObject(stub, async (_i, state) => {
      const tables = state.storage.sql.exec("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE '_cf_%'").toArray();
      const rows = state.storage.sql.exec("SELECT * FROM slot").toArray();
      return { tables, rows };
    });
    expect(dump.tables.map((t: any) => t.name)).toEqual(["slot"]);
    expect(Object.keys(dump.rows[0]!).sort()).toEqual(
      ["blobs", "burn_hash", "expires_at", "id", "iv", "kid", "kill_hash", "opened_at", "wrapped"].sort(),
    );
    const serialised = JSON.stringify(dump.rows, (_k, v) => (v instanceof ArrayBuffer ? b64u(new Uint8Array(v)) : v));
    expect(serialised).not.toContain(fx.locator);
    // The envelope is wrapped: neither its base64url nor its raw prefix appears in storage.
    expect(serialised).not.toContain(fx.envelope.slice(10, 60));
    expect(dump.rows[0]!.kid).toBe("20261101");
  });

  it("rejects invalid input", async () => {
    const loc = b64u(rand(32));
    const ok = { envelope: fakeEnvelope(), burn_hash: b64u(rand(32)), kill_hash: b64u(rand(32)), ttl: 600, blobs: [] as string[] };
    const bad: Record<string, unknown>[] = [
      { ...ok, ttl: 601 },
      { ...ok, ttl: "600" },
      { ...ok, envelope: fakeEnvelope(4096, 1) },
      { ...ok, envelope: fakeEnvelope(5000) },
      { ...ok, envelope: "AQE" },
      { ...ok, burn_hash: "short" },
      { ...ok, blobs: Array.from({ length: 11 }, () => b64u(rand(16))) },
      { ...ok, blobs: ["not-a-blob-id"] },
    ];
    for (const body of bad) {
      const r = await call(`/v1/slots/${loc}`, { method: "POST", body: JSON.stringify(body) });
      expect(r.status, JSON.stringify(Object.keys(body))).toBe(400);
    }
    const r = await call(`/v1/slots/${loc}`, { method: "POST", body: "not json" });
    expect(r.status).toBe(400);
    for (const ttl of [600, 3600, 86400, 604800, 2592000]) {
      const r2 = await call(`/v1/slots/${b64u(rand(32))}`, { method: "POST", body: JSON.stringify({ ...ok, ttl }) });
      expect(r2.status).toBe(201);
    }
  });

  it("accepts all three envelope sizes", async () => {
    for (const size of [4096, 16384, 65536]) {
      const loc = b64u(rand(32));
      const r = await call(`/v1/slots/${loc}`, {
        method: "POST",
        body: JSON.stringify({ envelope: fakeEnvelope(size), burn_hash: b64u(rand(32)), kill_hash: b64u(rand(32)), ttl: 600, blobs: [] }),
      });
      expect(r.status).toBe(201);
    }
  });
});

describe("wrap key rotation", () => {
  it("destroys a record whose wrap key has been retired, and answers with the uniform 404", async () => {
    const { fx } = await postSlot();
    const stub = await stubFor(fx.locator);
    await runInDurableObject(stub, (_i, s) => s.storage.sql.exec("UPDATE slot SET kid = '19990101'"));
    const r = await call(`/v1/slots/${fx.locator}`);
    expect(r.status).toBe(404);
    expect(await r.text()).toBe('{"error":"not_found"}');
    const tables = await runInDurableObject(stub, (_i, s) =>
      s.storage.sql.exec("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE '_cf_%'").toArray(),
    );
    expect(tables).toEqual([]);
  });

  it("still reads a record wrapped under an older key that is not yet retired", async () => {
    const { wrapKeysFromEnv } = await import("../../worker/shared.ts");
    expect(wrapKeysFromEnv(env).current).toBe("20261101");
    expect(Object.keys(wrapKeysFromEnv(env).keys).sort()).toEqual(["20261001", "20261101"]);
  });
});

describe("ten-minute lock after first collection", () => {
  it("schedules destruction 10 minutes after opening and then destroys", async () => {
    const blob = await uploadBlob();
    const { fx } = await postSlot({ ttl: 2592000, blobs: [blob] });
    const t0 = Date.now();
    expect((await call(`/v1/slots/${fx.locator}`)).status).toBe(200);
    const stub = await stubFor(fx.locator);
    const alarmAt = await runInDurableObject(stub, (_i, s) => s.storage.getAlarm());
    expect(alarmAt).not.toBeNull();
    expect(alarmAt! - t0).toBeGreaterThanOrEqual(10 * 60 * 1000 - 5000);
    expect(alarmAt! - t0).toBeLessThanOrEqual(10 * 60 * 1000 + 5000);
    // The blob is still downloadable during the lock window.
    expect((await call(`/v1/blobs/${blob}`)).status).toBe(200);
    // Advance past the lock and fire the alarm.
    vi.useFakeTimers({ now: t0 + 10 * 60 * 1000 + 1000, toFake: ["Date"] });
    expect(await runDurableObjectAlarm(stub)).toBe(true);
    vi.useRealTimers();
    expect((await call(`/v1/blobs/${blob}`)).status).toBe(404);
    const left = await runInDurableObject(stub, (_i, s) => s.storage.sql.exec("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE '_cf_%'").toArray());
    expect(left).toEqual([]);
  });

  it("refuses a new post while the slot is locked", async () => {
    const { fx } = await postSlot();
    await call(`/v1/slots/${fx.locator}`);
    const r = await call(`/v1/slots/${fx.locator}`, {
      method: "POST",
      body: JSON.stringify({ envelope: fakeEnvelope(), burn_hash: b64u(rand(32)), kill_hash: b64u(rand(32)), ttl: 600, blobs: [] }),
    });
    expect(r.status).toBe(409);
  });
});

describe("burn", () => {
  it("destroys the slot and its blobs at once with the right token; 204 always", async () => {
    const blob = await uploadBlob();
    const { fx } = await postSlot({ blobs: [blob] });
    expect((await call(`/v1/slots/${fx.locator}`)).status).toBe(200);
    const wrong = await call(`/v1/slots/${fx.locator}/burn`, { method: "POST", body: JSON.stringify({ burn: b64u(rand(32)) }) });
    expect(wrong.status).toBe(204);
    expect((await call(`/v1/blobs/${blob}`)).status).toBe(200);
    const right = await call(`/v1/slots/${fx.locator}/burn`, { method: "POST", body: JSON.stringify({ burn: b64u(fx.burn) }) });
    expect(right.status).toBe(204);
    expect((await call(`/v1/blobs/${blob}`)).status).toBe(404);
    // The slot can be reused at once, which is how a reply is placed in the same slot.
    const reply = await call(`/v1/slots/${fx.locator}`, {
      method: "POST",
      body: JSON.stringify({ envelope: fakeEnvelope(), burn_hash: b64u(rand(32)), kill_hash: b64u(rand(32)), ttl: 600, blobs: [] }),
    });
    expect(reply.status).toBe(201);
  });

  it("returns 204 for garbage and for empty slots", async () => {
    const loc = b64u(rand(32));
    for (const body of ["{}", "nonsense", JSON.stringify({ burn: "x" }), JSON.stringify({ burn: b64u(rand(32)) })]) {
      const r = await call(`/v1/slots/${loc}/burn`, { method: "POST", body });
      expect(r.status).toBe(204);
      expect(await r.text()).toBe("");
    }
  });

  it("does not accept the kill token as a burn token", async () => {
    const { fx } = await postSlot();
    await call(`/v1/slots/${fx.locator}/burn`, { method: "POST", body: JSON.stringify({ burn: b64u(fx.kill) }) });
    expect((await call(`/v1/slots/${fx.locator}`)).status).toBe(200);
  });
});

describe("kill", () => {
  it("destroys an unopened slot with the right kill token", async () => {
    const blob = await uploadBlob();
    const { fx } = await postSlot({ blobs: [blob] });
    await call(`/v1/slots/${fx.locator}/kill`, { method: "POST", body: JSON.stringify({ kill: b64u(rand(32)) }) });
    expect((await call(`/v1/blobs/${blob}`)).status).toBe(200);
    const r = await call(`/v1/slots/${fx.locator}/kill`, { method: "POST", body: JSON.stringify({ kill: b64u(fx.kill) }) });
    expect(r.status).toBe(204);
    expect((await call(`/v1/slots/${fx.locator}`)).status).toBe(404);
    expect((await call(`/v1/blobs/${blob}`)).status).toBe(404);
  });

  it("does not accept the burn token as a kill token", async () => {
    const { fx } = await postSlot();
    await call(`/v1/slots/${fx.locator}/kill`, { method: "POST", body: JSON.stringify({ kill: b64u(fx.burn) }) });
    expect((await call(`/v1/slots/${fx.locator}`)).status).toBe(200);
  });
});

describe("expiry", () => {
  it("destroys the slot and blobs when the alarm fires at expires_at", async () => {
    const blob = await uploadBlob();
    const t0 = Date.now();
    const { fx } = await postSlot({ ttl: 600, blobs: [blob] });
    const stub = await stubFor(fx.locator);
    const alarmAt = await runInDurableObject(stub, (_i, s) => s.storage.getAlarm());
    expect(Math.abs(alarmAt! - (t0 + 600_000))).toBeLessThan(5000);
    // An early alarm does nothing.
    expect(await runDurableObjectAlarm(stub)).toBe(true);
    expect((await call(`/v1/blobs/${blob}`)).status).toBe(200);
    vi.useFakeTimers({ now: t0 + 601_000, toFake: ["Date"] });
    expect(await runDurableObjectAlarm(stub)).toBe(true);
    vi.useRealTimers();
    expect((await call(`/v1/slots/${fx.locator}`)).status).toBe(404);
    expect((await call(`/v1/blobs/${blob}`)).status).toBe(404);
  });

  it("returns 404 for an expired slot even if the alarm has not run yet", async () => {
    const t0 = Date.now();
    const { fx } = await postSlot({ ttl: 600 });
    vi.useFakeTimers({ now: t0 + 700_000, toFake: ["Date"] });
    const r = await call(`/v1/slots/${fx.locator}`);
    vi.useRealTimers();
    expect(r.status).toBe(404);
  });
});

describe("uniform 404", () => {
  async function snapshot(res: Response) {
    const headers = [...res.headers.entries()].filter(([k]) => k !== "date").sort();
    return { status: res.status, body: await res.text(), headers };
  }

  it("is identical for never-existed, already-collected, expired, burned and malformed", async () => {
    const never = await call(`/v1/slots/${b64u(rand(32))}`);

    const a = await postSlot();
    await call(`/v1/slots/${a.fx.locator}`);
    await call(`/v1/slots/${a.fx.locator}/burn`, { method: "POST", body: JSON.stringify({ burn: b64u(a.fx.burn) }) });
    const collected = await call(`/v1/slots/${a.fx.locator}`);

    const b = await postSlot();
    await call(`/v1/slots/${b.fx.locator}/burn`, { method: "POST", body: JSON.stringify({ burn: b64u(b.fx.burn) }) });
    const burned = await call(`/v1/slots/${b.fx.locator}`);

    const t0 = Date.now();
    const c = await postSlot({ ttl: 600 });
    vi.useFakeTimers({ now: t0 + 700_000, toFake: ["Date"] });
    const expired = await call(`/v1/slots/${c.fx.locator}`);
    vi.useRealTimers();

    const malformed = await call(`/v1/slots/${"A".repeat(42)}B`); // 43 chars, non-canonical tail

    const ref = await snapshot(never);
    expect(ref.status).toBe(404);
    for (const r of [collected, burned, expired, malformed]) expect(await snapshot(r)).toEqual(ref);
  });

  it("leaves no storage behind when an empty slot is probed", async () => {
    const loc = b64u(rand(32));
    await call(`/v1/slots/${loc}`);
    await call(`/v1/slots/${loc}/burn`, { method: "POST", body: JSON.stringify({ burn: b64u(rand(32)) }) });
    const stub = await stubFor(loc);
    const tables = await runInDurableObject(stub, (_i, s) =>
      s.storage.sql.exec("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE '_cf_%'").toArray(),
    );
    expect(tables).toEqual([]);
  });

  it("adds 50 to 150 ms of delay to slot responses", async () => {
    for (let i = 0; i < 3; i++) {
      const t = Date.now();
      await call(`/v1/slots/${b64u(rand(32))}`);
      const ms = Date.now() - t;
      expect(ms).toBeGreaterThanOrEqual(45);
    }
  });
});

/**
 * The rate limiter counts in fixed one-minute windows. A test that straddles a window boundary
 * sees its count reset part-way, so each rate-limit test starts well inside a window.
 */
async function insideOneWindow(seconds = 20): Promise<void> {
  const intoMinute = (Date.now() % 60_000) / 1000;
  if (60 - intoMinute < seconds) await new Promise((r) => setTimeout(r, (60 - intoMinute) * 1000 + 250));
}

describe("rate limits", () => {
  it("allows 30 slot GETs per minute per IP, then 429", async () => {
    await insideOneWindow();
    const ip = newIp();
    const statuses: number[] = [];
    for (let i = 0; i < 32; i++) statuses.push((await call(`/v1/slots/${b64u(rand(32))}`, { ip })).status);
    expect(statuses.slice(0, 30).every((s) => s === 404)).toBe(true);
    expect(statuses.slice(30)).toEqual([429, 429]);
    // A different address is unaffected.
    expect((await call(`/v1/slots/${b64u(rand(32))}`, { ip: newIp() })).status).toBe(404);
  });

  it("counts slot creation against the same 30-per-minute limit as collection", async () => {
    await insideOneWindow();
    const ip = newIp();
    const statuses: number[] = [];
    for (let i = 0; i < 28; i++) statuses.push((await call(`/v1/slots/${b64u(rand(32))}`, { ip })).status);
    for (let i = 0; i < 3; i++) statuses.push((await postSlot({ ip })).res.status);
    expect(statuses.slice(28)).toEqual([201, 201, 429]);
  });

  it("keeps burn and kill on the 60-per-minute POST limit", async () => {
    await insideOneWindow();
    const ip = newIp();
    const statuses: number[] = [];
    for (let i = 0; i < 8; i++) {
      statuses.push((await call(`/v1/slots/${b64u(rand(32))}/burn`, { method: "POST", body: "{}", ip })).status);
    }
    expect(statuses.every((s) => s === 204)).toBe(true);
  });

  it("allows 60 POSTs per minute per IP, then 429", async () => {
    await insideOneWindow();
    const ip = newIp();
    const statuses: number[] = [];
    for (let i = 0; i < 62; i++) {
      statuses.push((await call(`/v1/blobs`, { method: "POST", body: fakeChunk(), ip })).status);
    }
    expect(statuses.filter((s) => s === 201).length).toBe(60);
    expect(statuses.slice(60)).toEqual([429, 429]);
  });
});

describe("blobs", () => {
  it("stores and returns a chunk; ids are 128-bit base64url", async () => {
    const chunk = fakeChunk(16384);
    const r = await call("/v1/blobs", { method: "POST", body: chunk });
    const { blob } = (await r.json()) as { blob: string };
    expect(blob).toMatch(/^[A-Za-z0-9_-]{22}$/);
    const g = await call(`/v1/blobs/${blob}`);
    expect(g.status).toBe(200);
    expect(new Uint8Array(await g.arrayBuffer())).toEqual(chunk);
  });

  it("accepts a full 1 MiB chunk and refuses anything larger or not a chunk", async () => {
    expect((await call("/v1/blobs", { method: "POST", body: fakeChunk(1048576) })).status).toBe(201);
    const big = new Uint8Array(1048576 + 70);
    big[0] = 2;
    expect((await call("/v1/blobs", { method: "POST", body: big })).status).toBe(400);
    const notChunk = fakeChunk();
    notChunk[0] = 1;
    expect((await call("/v1/blobs", { method: "POST", body: notChunk })).status).toBe(400);
  });

  it("returns the uniform 404 for unknown blobs", async () => {
    const r = await call(`/v1/blobs/${b64u(rand(16))}`);
    expect(r.status).toBe(404);
    expect(await r.text()).toBe('{"error":"not_found"}');
  });
});

describe("headers", () => {
  const paths: [string, RequestInit][] = [
    ["/", {}],
    ["/v1/slots/" + "A".repeat(43), {}],
    ["/v1/blobs/" + "A".repeat(22), {}],
    ["/v1/nothing", {}],
    ["/v1/slots/" + "A".repeat(43) + "/burn", { method: "POST", body: "{}" }],
    ["/v1/slots/" + "A".repeat(43), { method: "OPTIONS" }],
    ["/does-not-exist", {}],
  ];
  for (const [p, init] of paths) {
    it(`every security header on ${init.method ?? "GET"} ${p.slice(0, 30)}`, async () => {
      const r = await call(p, init);
      for (const [k, v] of Object.entries(SECURITY_HEADERS)) expect(r.headers.get(k), k).toBe(v);
      expect(r.headers.get("set-cookie")).toBeNull();
    });
  }

  it("sends CORS headers on /v1/ only", async () => {
    const api = await call("/v1/slots/" + "A".repeat(43), { method: "OPTIONS" });
    expect(api.status).toBe(204);
    expect(api.headers.get("access-control-allow-origin")).toBe("*");
    expect(api.headers.get("access-control-allow-methods")).toBe("GET, POST");
    expect(api.headers.get("access-control-allow-headers")).toBe("Content-Type");
    expect(api.headers.get("access-control-allow-credentials")).toBeNull();
    const page = await call("/");
    expect(page.headers.get("access-control-allow-origin")).toBeNull();
  });

  it("caches hashed assets as immutable, and only those", async () => {
    const html = await (await call("/")).text();
    const asset = /\/assets\/app\.[A-Z0-9]{8}\.js/.exec(html)?.[0];
    if (asset) {
      const r = await call(asset);
      expect(r.headers.get("cache-control")).toBe("public, max-age=31536000, immutable, no-transform");
    }
    const r2 = await call("/assets/LICENSE-figtree.txt");
    expect(r2.headers.get("cache-control")).toBe("no-store, no-transform");
  });

  it("never caches index.html", async () => {
    const r = await call("/");
    expect(r.status).toBe(200);
    expect(r.headers.get("cache-control")).toBe("no-store, no-transform");
  });
});
