// PDF cleaning (BRIEF 9). Loaded only when a PDF is attached (DECISIONS.md D-022).
//
// 1. The Info dictionary (author, title, creator, producer, dates) is removed.
// 2. XMP metadata streams on the document and on every page are removed.
// 3. PieceInfo (private editing-program data) is removed.
// 4. Annotation author names (/T) and creation dates are removed.
// 5. Every object that is no longer reachable from the document is deleted before saving.
//    Without this step, old Info dictionaries and earlier revisions left by incremental
//    saves would still be written out.
// The text and pictures inside the document are not changed.
import { PDFArray, PDFDict, PDFDocument, PDFName, PDFRef, PDFStream, type PDFObject } from "pdf-lib";

export class EncryptedPdfError extends Error {}

const DROP_KEYS = ["Metadata", "PieceInfo"].map((k) => PDFName.of(k));
const ANNOT_DROP_KEYS = ["T", "CreationDate", "M"].map((k) => PDFName.of(k));

function dictOf(obj: PDFObject | undefined): PDFDict | undefined {
  if (obj instanceof PDFDict) return obj;
  if (obj instanceof PDFStream) return obj.dict;
  return undefined;
}

export async function cleanPdf(bytes: Uint8Array): Promise<Uint8Array> {
  let doc: PDFDocument;
  try {
    doc = await PDFDocument.load(bytes, { updateMetadata: false, ignoreEncryption: false });
  } catch (e) {
    if (e instanceof Error && /encrypt/i.test(e.name + e.message)) throw new EncryptedPdfError();
    throw e;
  }
  if (doc.isEncrypted) throw new EncryptedPdfError();
  const ctx = doc.context;

  // 1. Info dictionary.
  ctx.trailerInfo.Info = undefined;

  // 2, 3, 4. Walk every object: strip metadata keys from dictionaries and annotation authors.
  for (const [, obj] of ctx.enumerateIndirectObjects()) {
    const d = dictOf(obj);
    if (!d) continue;
    for (const k of DROP_KEYS) d.delete(k);
    if (d.get(PDFName.of("Subtype")) && d.get(PDFName.of("Type"))?.toString() === "/Annot") {
      for (const k of ANNOT_DROP_KEYS) d.delete(k);
    } else if (d.get(PDFName.of("Rect")) && d.get(PDFName.of("Subtype"))) {
      // Annotations without an explicit /Type.
      for (const k of ANNOT_DROP_KEYS) d.delete(k);
    }
  }
  for (const k of DROP_KEYS) doc.catalog.delete(k);

  // 5. Delete everything not reachable from the catalog.
  const reachable = new Set<string>();
  const stack: PDFObject[] = [ctx.trailerInfo.Root as PDFObject];
  while (stack.length) {
    const o = stack.pop()!;
    if (o instanceof PDFRef) {
      const key = o.toString();
      if (reachable.has(key)) continue;
      reachable.add(key);
      const target = ctx.lookup(o);
      if (target) stack.push(target);
    } else if (o instanceof PDFDict) {
      for (const [, v] of o.entries()) stack.push(v);
    } else if (o instanceof PDFStream) {
      stack.push(o.dict);
    } else if (o instanceof PDFArray) {
      for (let i = 0; i < o.size(); i++) stack.push(o.get(i));
    }
  }
  for (const [ref] of ctx.enumerateIndirectObjects()) {
    if (!reachable.has(ref.toString())) ctx.delete(ref);
  }

  // A new file ID, so the cleaned file cannot be matched to the original by its ID.
  ctx.trailerInfo.ID = undefined;

  return doc.save({ useObjectStreams: false, addDefaultPage: false, updateFieldAppearances: false });
}
