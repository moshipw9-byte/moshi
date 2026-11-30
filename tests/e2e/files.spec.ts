import { test, expect, type Browser, type Page } from "@playwright/test";
import { readFileSync } from "node:fs";
import { inflateSync } from "node:zlib";
import { unzipSync, strFromU8 } from "fflate";

const FIX = (n: string) => new URL(`../fixtures/${n}`, import.meta.url).pathname;
const octet = () => 1 + Math.floor(Math.random() * 254);

async function context(browser: Browser) {
  return browser.newContext({ acceptDownloads: true, extraHTTPHeaders: { "CF-Connecting-IP": `10.${octet()}.${octet()}.${octet()}` } });
}

/** All readable text of a file: raw bytes, zip entries and inflated PDF streams. */
function readable(buf: Buffer): string {
  let text = buf.toString("latin1");
  if (buf.subarray(0, 4).toString("latin1") === "PK\u0003\u0004") {
    text += Object.values(unzipSync(new Uint8Array(buf))).map((d) => strFromU8(d)).join("\n");
  }
  for (const m of text.matchAll(/stream\r?\n([\s\S]*?)endstream/g)) {
    try {
      text += inflateSync(Buffer.from(m[1]!, "latin1")).toString("latin1");
    } catch {
      /* not deflated */
    }
  }
  return text;
}

/** JPEG segments before the image data; APP1 (0xE1) holds EXIF and XMP, COM (0xFE) holds comments. */
function jpegMarkers(buf: Buffer): number[] {
  const markers: number[] = [];
  let i = 2;
  while (i < buf.length && buf[i] === 0xff) {
    const m = buf[i + 1]!;
    markers.push(m);
    if (m === 0xda) break;
    i += 2 + buf.readUInt16BE(i + 2);
  }
  return markers;
}

async function writeAndAttach(p: Page, files: string[]) {
  await p.goto("/");
  await p.getByRole("button", { name: "Post a message" }).click();
  await p.getByLabel("Your message").fill("Files attached.");
  const chooser = p.waitForEvent("filechooser");
  await p.getByRole("button", { name: "Choose a file" }).click();
  await (await chooser).setFiles(files.map(FIX));
}

test("files are cleaned, sent, received intact, and deleted after collection", async ({ browser }) => {
  const names = ["photo.jpg", "picture.png", "report.pdf", "report.docx", "sheet.xlsx", "letter.odt", "notes.txt"];
  const senderCtx = await context(browser);
  const uploads: Buffer[] = [];
  senderCtx.on("request", (r) => {
    if (r.method() === "POST" && r.url().includes("/v1/blobs")) uploads.push(r.postDataBuffer() ?? Buffer.alloc(0));
  });
  const a = await senderCtx.newPage();
  await writeAndAttach(a, names);
  const list = a.locator("#file-list > li");
  await expect(list).toHaveCount(names.length, { timeout: 30_000 });
  await expect(a.getByText("Location, camera and date details were removed.").first()).toBeVisible();
  await expect(a.getByText("Names written in the document itself are not changed.").first()).toBeVisible();
  await expect(a.locator("#files-error")).toBeEmpty();

  await a.getByRole("button", { name: "Next: choose the sentence" }).click();
  const field = a.getByLabel("Your sentence");
  await expect(field).toHaveValue(/^(\S+ ){6}\S+$/);
  const sentence = await field.inputValue();
  await a.getByRole("button", { name: "Lock and send up" }).click();
  await expect(a.getByRole("heading", { name: "Sent up" })).toBeVisible({ timeout: 90_000 });

  // Every upload is ciphertext: version byte 2, and none of the file contents visible.
  expect(uploads.length).toBe(names.length);
  for (const u of uploads) {
    expect(u[0]).toBe(2);
    expect(u.toString("latin1")).not.toMatch(/VISIBLE-BODY-TEXT|SECRET|JFIF|%PDF|PK\u0003\u0004/);
  }

  const readerCtx = await context(browser);
  const blobGets: string[] = [];
  readerCtx.on("request", (r) => {
    if (r.method() === "GET" && /\/v1\/blobs\//.test(r.url())) blobGets.push(r.url());
  });
  const b = await readerCtx.newPage();
  await b.goto("/");
  await b.getByRole("button", { name: "Collect a message" }).click();
  await b.getByLabel("The sentence", { exact: true }).fill(sentence);
  await b.getByRole("button", { name: "Open the message" }).click();
  await expect(b.getByRole("heading", { name: "Your message" })).toBeVisible({ timeout: 90_000 });
  const items = b.locator("#read-file-list > li");
  await expect(items).toHaveCount(names.length);
  await expect(b.getByText("A saved file stays on this phone after the page closes.")).toBeVisible();
  await expect(b.getByRole("button", { name: "Save to this phone" })).toHaveCount(names.length, { timeout: 30_000 });

  const saved: Record<string, Buffer> = {};
  for (let i = 0; i < names.length; i++) {
    const dl = b.waitForEvent("download");
    await items.nth(i).getByRole("button", { name: "Save to this phone" }).click();
    const d = await dl;
    saved[d.suggestedFilename()] = readFileSync((await d.path())!);
  }
  expect(Object.keys(saved).sort()).toEqual([...names].sort());

  for (const [name, buf] of Object.entries(saved)) {
    expect(readable(buf), name).not.toMatch(/SECRET|U0VDUkVU/);
  }
  // Photos: no EXIF/XMP (APP1) and no comment (COM) segment, and still a JPEG.
  expect(jpegMarkers(saved["photo.jpg"]!)).not.toContain(0xe1);
  expect(jpegMarkers(saved["photo.jpg"]!)).not.toContain(0xfe);
  expect(saved["picture.png"]!.subarray(1, 4).toString()).toBe("PNG");
  expect(saved["picture.png"]!.toString("latin1")).not.toMatch(/tEXt|iTXt|zTXt/);
  // Documents keep their visible content.
  for (const n of ["report.docx", "sheet.xlsx", "letter.odt", "notes.txt"]) expect(readable(saved[n]!), n).toContain("VISIBLE-BODY-TEXT");
  expect(saved["report.pdf"]!.subarray(0, 5).toString()).toBe("%PDF-");

  // The photo can be viewed in the page without saving it.
  await items.nth(0).getByRole("button", { name: "View" }).click();
  await expect(items.nth(0).locator("img")).toBeVisible();
  // The EXIF orientation (rotate 90) was applied: the 64x32 photo is now 32 wide and 64 tall.
  const dims = await items.nth(0).locator("img").evaluate((img: HTMLImageElement) => [img.naturalWidth, img.naturalHeight]);
  expect(dims).toEqual([32, 64]);

  // Close and forget destroys the server copy and its files.
  await b.getByRole("button", { name: "Close and forget" }).click();
  await expect
    .poll(async () => {
      const statuses = await Promise.all(blobGets.map((u) => readerCtx.request.get(u).then((r) => r.status())));
      return statuses.every((s) => s === 404);
    }, { timeout: 15_000 })
    .toBe(true);

  await senderCtx.close();
  await readerCtx.close();
});

test("files that cannot be cleaned or are not allowed are refused with a clear reason", async ({ browser }) => {
  const ctx = await context(browser);
  const p = await ctx.newPage();
  await writeAndAttach(p, ["program.exe", "macro.docx"]);
  const err = p.locator("#files-error");
  await expect(err).toContainText("program.exe: this kind of file cannot be sent.", { timeout: 30_000 });
  await expect(err).toContainText("macro.docx: this document contains macros, which cannot be sent.");
  await expect(p.locator("#file-list > li")).toHaveCount(0);
  await ctx.close();
});

test("a file can be removed before sending", async ({ browser }) => {
  const ctx = await context(browser);
  const p = await ctx.newPage();
  await writeAndAttach(p, ["notes.txt", "photo.jpg"]);
  await expect(p.locator("#file-list > li")).toHaveCount(2, { timeout: 30_000 });
  await p.getByRole("button", { name: "Remove notes.txt" }).click();
  await expect(p.locator("#file-list > li")).toHaveCount(1);
  await expect(p.locator("#file-list")).not.toContainText("notes.txt");
  await ctx.close();
});
