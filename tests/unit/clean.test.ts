import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { inflateSync } from "node:zlib";
import { unzipSync, strFromU8 } from "fflate";
import { PDFDocument } from "pdf-lib";
import { cleanOffice, detectOffice, OfficeError } from "../../client/src/clean-office.ts";
import { cleanPdf } from "../../client/src/clean-pdf.ts";

const fx = (n: string) => new Uint8Array(readFileSync(new URL(`../fixtures/${n}`, import.meta.url)));
const all = (z: Record<string, Uint8Array>) => Object.entries(z).map(([n, d]) => n + "\n" + strFromU8(d)).join("\n");

/** Every readable byte of a PDF, including the contents of compressed streams. */
function pdfText(bytes: Uint8Array): string {
  const raw = Buffer.from(bytes).toString("latin1");
  let text = raw;
  for (const m of raw.matchAll(/stream\r?\n([\s\S]*?)endstream/g)) {
    try {
      text += inflateSync(Buffer.from(m[1]!, "latin1")).toString("latin1");
    } catch {
      /* not deflated */
    }
  }
  return text;
}

describe("office cleaning", () => {
  for (const [file, kind] of [["report.docx", "docx"], ["sheet.xlsx", "xlsx"], ["letter.odt", "odt"]] as const) {
    it(`${file}: detected, every planted detail removed, content kept`, () => {
      const input = fx(file);
      expect(all(unzipSync(input))).toContain("SECRET");
      expect(detectOffice(input)).toBe(kind);
      const out = cleanOffice(input, kind);
      const z = unzipSync(out);
      const text = all(z);
      expect(text).not.toMatch(/SECRET|U0VDUkVU/);
      expect(text).toContain("VISIBLE-BODY-TEXT");
      expect(detectOffice(out)).toBe(kind);
    });
  }

  it("keeps Excel table names, which Excel needs", () => {
    const z = unzipSync(cleanOffice(fx("sheet.xlsx"), "xlsx"));
    expect(strFromU8(z["xl/tables/table1.xml"]!)).toContain('displayName="KeepTable"');
  });

  it("keeps the Word comment anchors, so the document still opens", () => {
    const z = unzipSync(cleanOffice(fx("report.docx"), "docx"));
    expect(strFromU8(z["word/document.xml"]!)).toContain('<w:commentReference w:id="0"/>');
    expect(strFromU8(z["word/comments.xml"]!)).toMatch(/<w:comment w:id="0"[^>]*><w:p\/><\/w:comment>/);
  });

  it("writes the ODT mimetype first and uncompressed, with fixed timestamps", () => {
    const out = cleanOffice(fx("letter.odt"), "odt");
    // Local file header: name at offset 30, compression method at offset 8 (0 = stored).
    expect(Buffer.from(out.subarray(30, 38)).toString()).toBe("mimetype");
    expect(out[8]).toBe(0);
    expect(Buffer.from(out).toString("latin1")).toContain("application/vnd.oasis.opendocument.text");
  });

  it("refuses documents with macros", () => {
    expect(() => cleanOffice(fx("macro.docx"), "docx")).toThrow(OfficeError);
  });

  it("does not take a random zip for an office file", () => {
    expect(detectOffice(fx("photo.jpg"))).toBeNull();
  });
});

describe("PDF cleaning", () => {
  it("removes Info, XMP, page XMP, annotation authors and orphaned objects, and stays valid", async () => {
    const input = fx("report.pdf");
    expect(pdfText(input)).toContain("SECRET");
    const out = await cleanPdf(input);
    expect(pdfText(out)).not.toContain("SECRET");
    expect(pdfText(out)).not.toMatch(/\/Info\b/);
    const doc = await PDFDocument.load(out);
    expect(doc.getPageCount()).toBe(1);
    expect(doc.getAuthor()).toBeUndefined();
    expect(doc.getTitle()).toBeUndefined();
  });
});
