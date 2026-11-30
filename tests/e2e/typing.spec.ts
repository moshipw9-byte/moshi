import { test, expect, type Browser, type Page } from "@playwright/test";

const octet = () => 1 + Math.floor(Math.random() * 254);
const ctx = (browser: Browser) =>
  browser.newContext({ extraHTTPHeaders: { "CF-Connecting-IP": `10.${octet()}.${octet()}.${octet()}` } });

async function postGenerated(p: Page, text: string): Promise<string> {
  await p.goto("/");
  await p.getByRole("button", { name: "Post a message" }).click();
  await p.getByLabel("Your message").fill(text);
  await p.getByRole("button", { name: "Next: choose the sentence" }).click();
  await expect(p.getByLabel("Your sentence")).toHaveValue(/^(\S+ ){6}\S+$/);
  const s = await p.getByLabel("Your sentence").inputValue();
  await p.getByRole("button", { name: "Lock and send up" }).click();
  await expect(p.getByRole("heading", { name: "Sent up" })).toBeVisible({ timeout: 60_000 });
  return s;
}

async function typeAndOpen(p: Page, typed: string) {
  await p.goto("/");
  await p.getByRole("button", { name: "Collect a message" }).click();
  await p.getByLabel("The sentence", { exact: true }).fill(typed);
  await p.getByRole("button", { name: "Open the message" }).click();
}

test("full stops, a double-space full stop, commas and capitals added by a keyboard still open the message", async ({ browser }) => {
  const a = await ctx(browser);
  const s = await postGenerated(await a.newPage(), "keyboard proof");
  const w = s.split(" ");
  // What phone keyboards produce: capital first letter, ". " from a double space, a comma, a final full stop.
  const typed = `${w[0]![0]!.toUpperCase()}${w[0]!.slice(1)} ${w[1]}. ${w.slice(2, 4).join(", ")} ${w.slice(4).join(" ")}.`;
  const b = await ctx(browser);
  const p = await b.newPage();
  await typeAndOpen(p, typed);
  await expect(p.locator("#read-text")).toHaveText("keyboard proof", { timeout: 60_000 });
  await a.close();
  await b.close();
});

test("an autocorrected or misspelt word is caught before any attempt, with a suggestion", async ({ browser }) => {
  const a = await ctx(browser);
  const s = await postGenerated(await a.newPage(), "spelling");
  const w = s.split(" ");
  // Change one letter in the longest word.
  const i = w.reduce((best, x, k) => (x.length > w[best]!.length ? k : best), 0);
  const wrong = w[i]!.slice(0, -1) + (w[i]!.endsWith("x") ? "y" : "x");
  const typo = [...w.slice(0, i), wrong, ...w.slice(i + 1)].join(" ");
  const b = await ctx(browser);
  const p = await b.newPage();
  const gets: string[] = [];
  b.on("request", (r) => {
    if (r.method() === "GET" && r.url().includes("/v1/slots/")) gets.push(r.url());
  });
  await typeAndOpen(p, typo);
  await expect(p.getByRole("heading", { name: "Check these words" })).toBeVisible();
  await expect(p.locator("#collect-check-list")).toContainText(`“${wrong}” is not one of the words Moshi uses.`);
  await expect(p.locator("#collect-check-list")).toContainText("Did you mean");
  expect(gets).toEqual([]); // nothing was tried
  // Correct it and open.
  await p.getByLabel("The sentence", { exact: true }).fill(s);
  await p.getByRole("button", { name: "Open the message" }).click();
  await expect(p.locator("#read-text")).toHaveText("spelling", { timeout: 60_000 });
  await a.close();
  await b.close();
});

test("after a miss the typed sentence stays, so it can be compared and corrected", async ({ browser }) => {
  const b = await ctx(browser);
  const p = await b.newPage();
  await typeAndOpen(p, "this sentence was never used by anybody at all");
  await expect(p.getByRole("heading", { name: "No message is waiting under that sentence" })).toBeVisible({ timeout: 60_000 });
  await p.getByRole("button", { name: "Try again" }).click();
  await expect(p.getByLabel("The sentence", { exact: true })).toHaveValue("this sentence was never used by anybody at all");
  await b.close();
});

test("a lost answer while sending is retried, and a stored message is not reported as a failure", async ({ browser }) => {
  const a = await ctx(browser);
  const p = await a.newPage();
  let first = true;
  await p.route("**/v1/slots/*", async (route) => {
    if (route.request().method() === "POST" && first) {
      first = false;
      await route.fetch(); // the server stores it...
      await route.fulfill({ status: 502, body: "" }); // ...but the answer is lost on the way back
      return;
    }
    await route.continue();
  });
  const s = await postGenerated(p, "stored despite a lost answer");
  const b = await ctx(browser);
  const r = await b.newPage();
  await typeAndOpen(r, s);
  await expect(r.locator("#read-text")).toHaveText("stored despite a lost answer", { timeout: 60_000 });
  await a.close();
  await b.close();
});
