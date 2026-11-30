import { readFileSync } from "node:fs";
import { test, expect, type Page, type BrowserContext, type Request } from "@playwright/test";
import * as m from "../../crypto/index.ts";

// ------------------------------------------------------------------ helpers

const octet = () => 1 + Math.floor(Math.random() * 254);
/** Each context gets its own client address so the 5-per-minute limit applies per test, as in production. */
async function newContext(browser: import("@playwright/test").Browser, opts: { viewport?: { width: number; height: number } } = {}) {
  return browser.newContext({
    ...opts,
    // A random address per context (about 16 million choices), so runs never share a rate-limit counter.
    extraHTTPHeaders: { "CF-Connecting-IP": `10.${octet()}.${octet()}.${octet()}` },
  });
}

interface Watch {
  requests: Request[];
  pageErrors: string[];
}

function watch(ctx: BrowserContext): Watch {
  const w: Watch = { requests: [], pageErrors: [] };
  ctx.on("request", (r) => w.requests.push(r));
  ctx.on("page", (p) => p.on("pageerror", (e) => w.pageErrors.push(e.message)));
  // Leave now goes to a public site; answer it locally so tests never touch the network.
  void ctx.route("https://www.bbc.com/**", (r) => r.fulfill({ contentType: "text/html", body: "<title>Weather</title>weather" }));
  return w;
}

async function secretsFor(sentence: string, plaintextText: string) {
  const normalised = m.normaliseSentence(sentence);
  const master = await m.deriveMaster(normalised);
  const keyB = await m.hkdf32(master, m.INFO.aesgcm);
  const k = await m.deriveSlotKeys(master);
  const forms = (b: Uint8Array) => [m.toHex(b), m.b64uEncode(b), Buffer.from(b).toString("base64")];
  return [sentence.trim(), normalised, plaintextText, ...forms(master), ...forms(k.keyA), ...forms(keyB)];
}

/** BRIEF 14 leak test: no request URL, header or body carries a secret, and no request leaves the site (except Leave now). */
async function assertNoLeaks(w: Watch, secrets: string[], origin: string) {
  for (const r of w.requests) {
    const url = new URL(r.url());
    if (url.protocol === "data:" || url.protocol === "blob:") continue;
    if (url.origin !== origin) {
      expect(url.href, "only Leave now may leave the site").toMatch(/^https:\/\/www\.bbc\.com\/weather/);
      continue;
    }
    const headers = JSON.stringify(await r.allHeaders());
    const body = r.postData() ?? "";
    for (const s of secrets) {
      if (!s || s.length < 6) continue;
      expect(r.url().includes(s), `secret in URL ${r.url()}`).toBe(false);
      expect(headers.includes(s), `secret in headers of ${r.url()}`).toBe(false);
      expect(body.includes(s), `secret in body of ${r.url()}`).toBe(false);
    }
  }
}

/** BRIEF 14 storage test. */
async function assertNoStorage(page: Page) {
  const s = await page.evaluate(async () => ({
    local: localStorage.length,
    session: sessionStorage.length,
    cookie: document.cookie,
    idb: indexedDB.databases ? (await indexedDB.databases()).length : 0,
    caches: "caches" in self ? (await caches.keys()).length : 0,
    sw: navigator.serviceWorker ? (await navigator.serviceWorker.getRegistrations()).length : 0,
  }));
  expect(s).toEqual({ local: 0, session: 0, cookie: "", idb: 0, caches: 0, sw: 0 });
  expect(await page.context().cookies()).toEqual([]);
}

async function assertNeutral(page: Page) {
  expect(await page.title()).toBe("Notes");
  expect(new URL(page.url()).pathname).toBe("/");
  expect(new URL(page.url()).search + new URL(page.url()).hash).toBe("");
  expect(await page.getAttribute("html", "translate")).toBe("no");
  expect(await page.locator('meta[name="google"][content="notranslate"]').count()).toBe(1);
}

async function post(page: Page, text: string, sentence?: string): Promise<string> {
  await page.goto("/");
  await page.getByRole("button", { name: "Post a message" }).click();
  await page.getByLabel("Your message").fill(text);
  await page.getByRole("button", { name: "Next: choose the sentence" }).click();
  const field = page.getByLabel("Your sentence");
  await expect(field).toHaveValue(/^(\S+ ){6}\S+$/);
  if (sentence) await field.fill(sentence);
  const used = await field.inputValue();
  await assertNeutral(page);
  await page.getByRole("button", { name: "Lock and send up" }).click();
  await expect(page.getByRole("heading", { name: "Sent up" })).toBeVisible({ timeout: 60_000 });
  return used;
}

async function collect(page: Page, sentence: string) {
  await page.goto("/");
  await page.getByRole("button", { name: "Collect a message" }).click();
  await page.getByLabel("The sentence", { exact: true }).fill(sentence);
  await page.getByRole("button", { name: "Open the message" }).click();
  await expect(
    page.getByRole("heading", { name: /Your message|No message is waiting under that sentence/ }),
  ).toBeVisible({ timeout: 60_000 });
}

// --------------------------------------------------------------------- tests

test("post, collect once, reply with a new sentence, collect the reply", async ({ browser, baseURL }) => {
  const sender = await newContext(browser);
  const ws = watch(sender);
  const a = await sender.newPage();
  const text = "Meet at six. Check word: lantern.";
  const sentence = await post(a, text);
  await expect(page(a).sentExpiry).toHaveText(/^\w+day \d{1,2} \w+ at \d{2}:\d{2}$/);
  await expect(a.getByRole("heading", { name: "What to do now" })).toBeVisible();
  await expect(a.getByText("Tell your contact the sentence, face to face.")).toBeVisible();
  await expect(a.getByText("Do not open the message yourself.")).toBeVisible();
  await assertNoStorage(a);

  const recipient = await newContext(browser);
  const wr = watch(recipient);
  const b = await recipient.newPage();
  // Capitals and extra spaces are ignored.
  await collect(b, `  ${sentence.toUpperCase().replace(/ /g, "  \t")} `);
  await expect(b.locator("#read-text")).toHaveText(text);
  await expect(b.locator("#read-text")).toHaveAttribute("translate", "no");
  await assertNeutral(b);

  // Within the 10-minute lock, the same sentence can reopen it (a lost page does not lose it).
  const third = await newContext(browser);
  const c = await third.newPage();
  await collect(c, sentence);
  await expect(c.locator("#read-text")).toHaveText(text);

  // Reply.
  await b.getByRole("button", { name: "Reply", exact: true }).click();
  await b.getByLabel("Your reply").fill("Six is fine. Check word: lantern.");
  // The new sentence is chosen automatically; the editor is folded away until asked for.
  // Changing the sentence is off by default (D-063); here the replier turns it on.
  await expect(b.getByLabel("Also change the sentence after this reply")).not.toBeChecked();
  await expect(b.getByRole("button", { name: "Choose the new sentence myself" })).toBeHidden();
  await b.getByLabel("Also change the sentence after this reply").check();
  await expect(b.getByRole("textbox", { name: "New sentence for next time" })).toBeHidden();
  await b.getByRole("button", { name: "Choose the new sentence myself" }).click();
  const nextField = b.getByRole("textbox", { name: "New sentence for next time" });
  await expect(nextField).toHaveValue(/^(\S+ ){6}\S+$/);
  const next = await nextField.inputValue();
  await b.getByRole("button", { name: "Lock and send the reply" }).click();
  await expect(b.getByRole("heading", { name: "Sent up" })).toBeVisible({ timeout: 60_000 });
  await expect(b.locator("#sent-next-sentence")).toHaveText(next);
  // The replier is told plainly which sentence opens the reply (the old one), and that the new one comes after.
  await expect(b.getByRole("heading", { name: "What happens next" })).toBeVisible();
  await expect(b.getByText("Now: your contact opens this reply with the sentence you both use today.")).toBeVisible();
  await expect(b.getByText("After that: you both use this new sentence for every message and reply.")).toBeVisible();

  // Collecting with the NEW sentence finds nothing yet, and the screen explains why.
  const early = await newContext(browser);
  const e = await early.newPage();
  await collect(e, next);
  await expect(e.getByRole("heading", { name: "No message is waiting under that sentence" })).toBeVisible();
  await expect(e.getByText("A reply that sets a new sentence still waits under the old sentence.")).toBeVisible();
  await early.close();
  await assertNoStorage(b);

  // The sender collects the reply under the original sentence and learns the new one.
  await collect(a, sentence);
  await expect(a.locator("#read-text")).toHaveText("Six is fine. Check word: lantern.");
  await expect(a.locator("#read-next-sentence")).toHaveText(next);

  // The sender's next reply goes under the new sentence.
  await a.getByRole("button", { name: "Reply", exact: true }).click();
  await expect(a.getByText("Your reply waits under the new sentence your contact set.")).toBeVisible();
  await a.getByLabel("Your reply").fill("Agreed.");
  await expect(a.getByLabel("Also change the sentence after this reply")).not.toBeChecked();
  await a.getByRole("button", { name: "Lock and send the reply" }).click();
  await expect(a.getByRole("heading", { name: "Sent up" })).toBeVisible({ timeout: 60_000 });
  await collect(b, next);
  await expect(b.locator("#read-text")).toHaveText("Agreed.");
  await expect(b.locator("#read-next")).toBeHidden();
  await assertNoStorage(a);
  await assertNoStorage(b);

  const secrets = [
    ...(await secretsFor(sentence, text)),
    ...(await secretsFor(next, "Six is fine. Check word: lantern.")),
  ];
  await assertNoLeaks(ws, secrets, baseURL!);
  await assertNoLeaks(wr, secrets, baseURL!);
  expect(ws.pageErrors).toEqual([]);
  expect(wr.pageErrors).toEqual([]);
  await Promise.all([sender.close(), recipient.close(), third.close()]);
});

function page(p: Page) {
  return { sentExpiry: p.locator("#sent-expires") };
}

test("the home screen explains how Moshi works in three steps", async ({ browser }) => {
  const ctx = await newContext(browser);
  const p = await ctx.newPage();
  await p.goto("/");
  await expect(p.getByRole("heading", { name: "How it works" })).toBeVisible();
  await expect(p.getByText("You tell your contact the sentence face to face. There is no link to send.")).toBeVisible();
  await expect(p.getByText("Open a message someone left for you.")).toBeVisible();
  await p.getByRole("button", { name: "Post a message" }).click();
  await expect(p.getByText("Step 1 of 2")).toBeVisible();
  await ctx.close();
});

test("a wrong sentence shows the same screen as an empty slot", async ({ browser }) => {
  const ctx = await newContext(browser);
  const p = await ctx.newPage();
  const sentence = await post(p, "hello there");
  // An extra word on a suggested sentence is questioned first; pressing Open again tries it as it is.
  await p.goto("/");
  await p.getByRole("button", { name: "Collect a message" }).click();
  await p.getByLabel("The sentence", { exact: true }).fill(sentence + " extra");
  await p.getByRole("button", { name: "Open the message" }).click();
  await expect(p.getByRole("heading", { name: "Check these words" })).toBeVisible();
  await expect(p.locator("#collect-check-list")).toContainText("You typed 8 words.");
  await p.getByRole("button", { name: "Open the message" }).click();
  await expect(p.getByRole("heading", { name: "No message is waiting under that sentence" })).toBeVisible({ timeout: 60_000 });
  // The typed text stays, so it can be compared with what the sender said.
  await p.getByRole("button", { name: "Try again" }).click();
  await expect(p.getByLabel("The sentence", { exact: true })).toHaveValue(sentence + " extra");
  await ctx.close();
});

test("weak typed sentences are refused; a strong typed sentence is accepted", async ({ browser }) => {
  const ctx = await newContext(browser);
  const p = await ctx.newPage();
  await p.goto("/");
  await p.getByRole("button", { name: "Post a message" }).click();
  await p.getByLabel("Your message").fill("test");
  await p.getByRole("button", { name: "Next: choose the sentence" }).click();
  const field = p.getByLabel("Your sentence");
  await expect(field).toHaveValue(/\S/);
  const send = p.getByRole("button", { name: "Lock and send up" });

  await field.fill("only five words right here");
  await send.click();
  await expect(p.getByRole("alert")).toContainText("Use at least six words. You have 5.");

  await field.fill("The quick brown fox jumps over the lazy dog");
  await send.click();
  await expect(p.getByRole("alert")).toContainText("This is a known phrase.");

  await field.fill("Our Father, who art in Heaven, hallowed be thy name");
  await send.click();
  await expect(p.getByRole("alert")).toContainText("This is a known phrase.");

  for (const weak of ["the the the the the the the", "my name is john and i live here", "we will meet at the market on friday"]) {
    await field.fill(weak);
    await send.click();
    await expect(p.getByRole("alert")).toContainText("too easy to guess", { timeout: 20_000 });
    await expect(p.locator("#meter-word")).toHaveText(/Weak|Fair/);
  }

  // Unique per run, so that projects running one after another do not share a slot.
  await field.fill(`grandmother's purple bicycle argued quietly with seventeen pelicans ${Math.random().toString(36).slice(2, 8)}`);
  await expect(p.locator("#meter-word")).toHaveText("Strong", { timeout: 20_000 });
  await send.click();
  await expect(p.getByRole("heading", { name: "Sent up" })).toBeVisible({ timeout: 60_000 });
  await ctx.close();
});

test("Leave now clears the page and replaces it with a neutral site", async ({ browser }) => {
  const ctx = await newContext(browser);
  watch(ctx);
  const p = await ctx.newPage();
  await p.goto("/");
  await p.getByRole("button", { name: "Post a message" }).click();
  await p.getByLabel("Your message").fill("secret words");
  const before = await p.evaluate(() => history.length);
  await p.getByRole("button", { name: "Leave now" }).click();
  await p.waitForURL("https://www.bbc.com/weather**");
  expect(await p.evaluate(() => history.length)).toBe(before);
  await assertNoStorage(p);
  await ctx.close();
});

test("pressing Escape twice within a second leaves; once does not", async ({ browser }) => {
  const ctx = await newContext(browser);
  watch(ctx);
  const p = await ctx.newPage();
  await p.goto("/");
  await p.keyboard.press("Escape");
  await p.waitForTimeout(1200);
  await p.keyboard.press("Escape");
  await p.waitForTimeout(300);
  expect(p.url()).not.toContain("bbc.com");
  await p.keyboard.press("Escape");
  await p.keyboard.press("Escape");
  await p.waitForURL("https://www.bbc.com/weather**");
  await ctx.close();
});

test("the message hides when the page is hidden and returns when visible", async ({ browser }) => {
  const ctx = await newContext(browser);
  const p = await ctx.newPage();
  const sentence = await post(p, "hide me");
  await collect(p, sentence);
  await expect(p.locator("#read-text")).toBeVisible();
  const setVisibility = (state: "hidden" | "visible") =>
    p.evaluate((s) => {
      Object.defineProperty(document, "visibilityState", { configurable: true, get: () => s });
      document.dispatchEvent(new Event("visibilitychange"));
    }, state);
  await setVisibility("hidden");
  await expect(p.locator("#read-text")).toBeHidden();
  await expect(p.locator("#cover")).toBeVisible();
  await setVisibility("visible");
  await expect(p.locator("#read-text")).toBeVisible();
  await expect(p.locator("#cover")).toBeHidden();
  await ctx.close();
});

test("Close and forget destroys the server copy; reopening then finds nothing", async ({ browser }) => {
  const ctx = await newContext(browser);
  const p = await ctx.newPage();
  const sentence = await post(p, "close me");
  await collect(p, sentence);
  await expect(p.locator("#read-text")).toHaveText("close me");
  // A reload keeps the server copy: it can be opened again.
  await p.reload();
  await collect(p, sentence);
  await expect(p.locator("#read-text")).toHaveText("close me");
  await p.getByRole("button", { name: "Close and forget" }).click();
  const other = await newContext(browser);
  const q = await other.newPage();
  await expect.poll(async () => {
    await collect(q, sentence);
    return q.getByRole("heading", { name: "No message is waiting under that sentence" }).isVisible();
  }, { timeout: 30_000 }).toBe(true);
  await ctx.close();
  await other.close();
});

test("Close and forget empties the message from the page", async ({ browser }) => {
  const ctx = await newContext(browser);
  const p = await ctx.newPage();
  const sentence = await post(p, "forget me");
  await collect(p, sentence);
  await p.getByRole("button", { name: "Close and forget" }).click();
  await expect(p.getByRole("heading", { name: "Leave a message only one person can open." })).toBeVisible();
  expect(await p.locator("#read-text").textContent()).toBe("");
  expect(await p.content()).not.toContain("forget me");
  await ctx.close();
});

test("every text field switches off browser help", async ({ browser }) => {
  const ctx = await newContext(browser);
  const p = await ctx.newPage();
  await p.goto("/");
  const fields = p.locator("textarea, input[type=text]");
  const n = await fields.count();
  expect(n).toBeGreaterThan(0);
  for (let i = 0; i < n; i++) {
    const f = fields.nth(i);
    await expect(f).toHaveAttribute("autocomplete", "off");
    await expect(f).toHaveAttribute("autocorrect", "off");
    await expect(f).toHaveAttribute("autocapitalize", "off");
    await expect(f).toHaveAttribute("spellcheck", "false");
    await expect(f).toHaveAttribute("translate", "no");
  }
  await ctx.close();
});

test("index.html carries integrity on every script and stylesheet, and security headers", async ({ browser }) => {
  const ctx = await newContext(browser);
  const p = await ctx.newPage();
  const res = await p.goto("/");
  expect(res!.headers()["content-security-policy"]).toContain("default-src 'none'");
  expect(res!.headers()["cache-control"]).toBe("no-store, no-transform");
  for (const sel of ["script[src]", 'link[rel="stylesheet"]']) {
    const els = p.locator(sel);
    const n = await els.count();
    expect(n).toBeGreaterThan(0);
    for (let i = 0; i < n; i++) await expect(els.nth(i)).toHaveAttribute("integrity", /^sha384-/);
  }
  expect(await p.locator("[style]").count()).toBe(0);
  await ctx.close();
});

test("a rate-limited attempt shows the wait message", async ({ browser }) => {
  // The limit itself (30 a minute) is tested against the Worker in tests/api. Here the server's
  // 429 is simulated, so that the browser test does not need 31 slow key derivations.
  const ctx = await newContext(browser);
  const p = await ctx.newPage();
  await p.route("**/v1/slots/**", (r) =>
    r.fulfill({ status: 429, contentType: "application/json", body: '{"error":"rate_limited"}' }),
  );
  await p.goto("/");
  await p.getByRole("button", { name: "Collect a message" }).click();
  await p.getByLabel("The sentence", { exact: true }).fill("nobody wrote this sentence at any time today ok");
  await p.getByRole("button", { name: "Open the message" }).click();
  await expect(p.getByRole("alert")).toContainText("Please wait a few minutes before trying again.", { timeout: 60_000 });
  await expect(p.getByRole("alert")).toContainText("share the same internet connection");
  await ctx.close();
});

test("the numbers page is private: nothing without the key, exact totals with it", async ({ browser }) => {
  const key = /STATS_KEY=(.+)/.exec(readFileSync(".dev.vars.e2e", "utf8"))![1]!.trim();
  const ctx = await newContext(browser);
  const w = watch(ctx);
  const p = await ctx.newPage();
  await post(p, "counted");
  const res = await p.goto("/stats");
  expect(res!.headers()["cache-control"]).toBe("no-store, no-transform");
  expect(await p.title()).toBe("Notes");
  await expect(p.getByRole("heading", { name: "Moshi in numbers" })).toBeVisible();
  await expect(p.locator("#stats-table")).toBeHidden();
  // A wrong key shows nothing.
  await p.getByLabel("Access key").fill("not-the-key-not-the-key-not-the-key-xx");
  await p.getByRole("button", { name: "Show the numbers" }).click();
  await expect(p.getByRole("alert")).toHaveText("Nothing was found for that key.");
  await expect(p.locator("#stats-table")).toBeHidden();
  // The right key shows exact numbers, and the field is emptied.
  await p.getByLabel("Access key").fill(key);
  await p.getByRole("button", { name: "Show the numbers" }).click();
  const table = p.locator("#stats-table");
  await expect(table).toBeVisible();
  await expect(p.getByLabel("Access key")).toHaveValue("");
  await expect(table.locator("thead th")).toHaveText(["Week of", "Posted", "Collected", "Expired unread"]);
  const posted = Number((await table.locator("tbody tr").first().locator("td").first().textContent())!.replace(/,/g, ""));
  expect(posted).toBeGreaterThanOrEqual(1);
  // The key never appears in an address.
  for (const r of w.requests) expect(r.url()).not.toContain(key);
  await ctx.close();
});

test("a page left open across a deployment still sends and opens messages", async ({ browser }) => {
  // After a deployment, every asset of the previous release returns 404. Simulate that for a
  // page that was loaded before it: once loaded, block all of /assets/.
  const ctx = await newContext(browser);
  const p = await ctx.newPage();
  await p.goto("/");
  await expect(p.getByRole("button", { name: "Post a message" })).toBeVisible();
  await p.route("**/assets/**", (r) => r.fulfill({ status: 404, body: "" }));
  await p.getByRole("button", { name: "Post a message" }).click();
  await p.getByLabel("Your message").fill("survives a deployment");
  await p.getByRole("button", { name: "Next: choose the sentence" }).click();
  const field = p.getByLabel("Your sentence");
  await expect(field).toHaveValue(/^(\S+ ){6}\S+$/);
  const sentence = await field.inputValue();
  await p.getByRole("button", { name: "Lock and send up" }).click();
  await expect(p.getByRole("heading", { name: "Sent up" })).toBeVisible({ timeout: 60_000 });
  await p.getByRole("button", { name: "Done" }).click();
  await p.getByRole("button", { name: "Collect a message" }).click();
  await p.getByLabel("The sentence", { exact: true }).fill(sentence);
  await p.getByRole("button", { name: "Open the message" }).click();
  await expect(p.locator("#read-text")).toHaveText("survives a deployment", { timeout: 60_000 });
  // An on-demand part that is gone (the strength checker for a typed sentence) says so plainly.
  await p.getByRole("button", { name: "Close and forget" }).click();
  await p.getByRole("button", { name: "Post a message" }).click();
  await p.getByLabel("Your message").fill("x");
  await p.getByRole("button", { name: "Next: choose the sentence" }).click();
  await p.getByLabel("Your sentence").fill("grandmother's purple bicycle argued quietly with seventeen pelicans");
  await p.getByRole("button", { name: "Lock and send up" }).click();
  await expect(p.getByRole("alert")).toContainText("Moshi was updated while this page was open.", { timeout: 20_000 });
  await ctx.close();
});
