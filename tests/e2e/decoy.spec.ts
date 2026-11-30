import { test, expect, type Browser, type Page } from "@playwright/test";

const octet = () => 1 + Math.floor(Math.random() * 254);
const ctx = (browser: Browser) =>
  browser.newContext({ extraHTTPHeaders: { "CF-Connecting-IP": `10.${octet()}.${octet()}.${octet()}` } });

const REAL_TEXT = "The meeting moved to Thursday. Check word: lantern.";
const NOTE = "Remember to bring the charger on Sunday.";

/** Post a message with a decoy. Returns both sentences. */
async function postWithDecoy(p: Page): Promise<{ real: string; decoy: string }> {
  await p.goto("/");
  await p.getByRole("button", { name: "Post a message" }).click();
  await p.getByLabel("Your message").fill(REAL_TEXT);
  await p.getByRole("button", { name: "Next: choose the sentence" }).click();
  const realField = p.getByLabel("Your sentence");
  await expect(realField).toHaveValue(/^(\S+ ){6}\S+$/);
  const real = await realField.inputValue();
  await p.getByRole("button", { name: "Add a decoy sentence for emergencies" }).click();
  await expect(p.getByRole("heading", { name: "Add a decoy sentence" })).toBeVisible();
  await expect(p.getByText("Your contact must know both sentences, and must know which one is the decoy.")).toBeVisible();
  const decoyField = p.getByLabel("Decoy sentence");
  await expect(decoyField).toHaveValue(/^(\S+ ){6}\S+$/);
  const decoy = await decoyField.inputValue();
  await p.getByLabel("Harmless note to show").fill(NOTE);
  await p.getByRole("button", { name: "Save the decoy" }).click();
  await expect(p.getByText("A decoy sentence is added.")).toBeVisible();
  await p.getByRole("button", { name: "Lock and send up" }).click();
  await expect(p.getByRole("heading", { name: "Sent up" })).toBeVisible({ timeout: 90_000 });
  await expect(p.getByText("Also tell them the decoy sentence, and that it is the decoy.")).toBeVisible();
  // Both sentences can be shown again, labelled.
  await p.getByRole("button", { name: "Show the sentence again" }).click();
  await expect(p.locator("#sent-sentence")).toHaveText(real);
  await expect(p.locator("#sent-decoy-sentence")).toHaveText(decoy);
  return { real, decoy };
}

async function collect(p: Page, sentence: string): Promise<"message" | "nothing"> {
  await p.goto("/");
  await p.getByRole("button", { name: "Collect a message" }).click();
  await p.getByLabel("The sentence", { exact: true }).fill(sentence);
  await p.getByRole("button", { name: "Open the message" }).click();
  const h = p.getByRole("heading", { name: /^Your message$|^No message is waiting under that sentence$/ });
  await expect(h).toBeVisible({ timeout: 90_000 });
  return (await h.textContent()) === "Your message" ? "message" : "nothing";
}

/** The shape of the Read screen: visible headings and buttons, in order. */
async function readShape(p: Page): Promise<string[]> {
  return p.locator("section[data-screen=read]").evaluate((sec) =>
    [...sec.querySelectorAll<HTMLElement>("h1, h2, button, .banner")]
      .filter((el) => el.offsetParent !== null)
      .map((el) => `${el.tagName}:${el.textContent?.trim()}`),
  );
}

test("the decoy sentence shows the harmless note and destroys the real message", async ({ browser }) => {
  const sender = await ctx(browser);
  const { real, decoy } = await postWithDecoy(await sender.newPage());

  const forced = await ctx(browser);
  const f = await forced.newPage();
  const killRequests: string[] = [];
  const burnRequests: string[] = [];
  forced.on("request", (r) => {
    if (r.url().endsWith("/kill")) killRequests.push(r.url());
    if (r.url().endsWith("/burn")) burnRequests.push(r.url());
  });
  expect(await collect(f, decoy)).toBe("message");
  await expect(f.locator("#read-text")).toHaveText(NOTE);
  const decoyShape = await readShape(f);
  // Kill for the real slot is sent at once; the decoy itself is burned when closed, like any message.
  await expect.poll(() => killRequests.length, { timeout: 15_000 }).toBe(1);
  expect(burnRequests.length).toBe(0);
  await f.getByRole("button", { name: "Close and forget" }).click();
  await expect.poll(() => burnRequests.length, { timeout: 15_000 }).toBe(1);

  // The real message is gone.
  const later = await ctx(browser);
  expect(await collect(await later.newPage(), real)).toBe("nothing");

  // Nothing on the decoy's Read screen differs from an ordinary collection.
  const plainSender = await ctx(browser);
  const ps = await plainSender.newPage();
  await ps.goto("/");
  await ps.getByRole("button", { name: "Post a message" }).click();
  await ps.getByLabel("Your message").fill("ordinary");
  await ps.getByRole("button", { name: "Next: choose the sentence" }).click();
  await expect(ps.getByLabel("Your sentence")).toHaveValue(/^(\S+ ){6}\S+$/);
  const plain = await ps.getByLabel("Your sentence").inputValue();
  await ps.getByRole("button", { name: "Lock and send up" }).click();
  await expect(ps.getByRole("heading", { name: "Sent up" })).toBeVisible({ timeout: 90_000 });
  const reader = await ctx(browser);
  const r = await reader.newPage();
  expect(await collect(r, plain)).toBe("message");
  expect(await readShape(r)).toEqual(decoyShape);

  for (const c of [sender, forced, later, plainSender, reader]) await c.close();
});

test("the real sentence shows the real message and destroys the decoy", async ({ browser }) => {
  const sender = await ctx(browser);
  const { real, decoy } = await postWithDecoy(await sender.newPage());
  const reader = await ctx(browser);
  const r = await reader.newPage();
  expect(await collect(r, real)).toBe("message");
  await expect(r.locator("#read-text")).toHaveText(REAL_TEXT);
  const later = await ctx(browser);
  const l = await later.newPage();
  await expect.poll(async () => collect(l, decoy), { timeout: 60_000, intervals: [2_000] }).toBe("nothing");
  for (const c of [sender, reader, later]) await c.close();
});

test("the decoy sentence must differ from the real one, and the decoy can be removed", async ({ browser }) => {
  const c = await ctx(browser);
  const p = await c.newPage();
  await p.goto("/");
  await p.getByRole("button", { name: "Post a message" }).click();
  await p.getByLabel("Your message").fill("x");
  await p.getByRole("button", { name: "Next: choose the sentence" }).click();
  await expect(p.getByLabel("Your sentence")).toHaveValue(/\S/);
  const real = await p.getByLabel("Your sentence").inputValue();
  await p.getByRole("button", { name: "Add a decoy sentence for emergencies" }).click();
  await p.getByLabel("Decoy sentence").fill(real.toUpperCase());
  await p.getByLabel("Harmless note to show").fill(NOTE);
  await p.getByRole("button", { name: "Save the decoy" }).click();
  await expect(p.getByRole("alert").filter({ hasText: /./ })).toContainText(
    /The decoy sentence must be different from the real sentence|too easy to guess|known phrase/,
  );
  await p.getByRole("button", { name: "Suggest another sentence" }).click();
  await p.getByRole("button", { name: "Save the decoy" }).click();
  await expect(p.getByText("A decoy sentence is added.")).toBeVisible();
  await p.getByRole("button", { name: "Remove the decoy" }).click();
  await expect(p.getByText("A decoy sentence is added.")).toBeHidden();
  await expect(p.getByRole("button", { name: "Add a decoy sentence for emergencies" })).toBeVisible();
  await c.close();
});
