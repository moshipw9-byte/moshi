// Builds tests/fixtures/report.pdf with identifying details in the Info dictionary, an XMP
// stream, a page-level XMP stream, an annotation author, and an orphaned old Info object.
import { PDFDocument, PDFName, PDFString, StandardFonts } from "pdf-lib";
import { writeFileSync } from "node:fs";
const doc = await PDFDocument.create({ updateMetadata: false });
doc.setAuthor("SECRET-AUTHOR-NAME");
doc.setTitle("SECRET-TITLE");
doc.setCreator("SECRET-CREATOR-APP");
doc.setProducer("SECRET-PRODUCER");
doc.setKeywords(["SECRET-KEYWORDS"]);
const page = doc.addPage([300, 200]);
const font = await doc.embedFont(StandardFonts.Helvetica);
page.drawText("VISIBLE-BODY-TEXT", { x: 20, y: 100, size: 14, font });
const xmp = `<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:creator>SECRET-XMP-AUTHOR</dc:creator></rdf:Description></rdf:RDF></x:xmpmeta>`;
const ctx = doc.context;
const meta = ctx.stream(xmp, { Type: "Metadata", Subtype: "XML" });
doc.catalog.set(PDFName.of("Metadata"), ctx.register(meta));
page.node.set(PDFName.of("Metadata"), ctx.register(ctx.stream(xmp.replace("SECRET-XMP-AUTHOR", "SECRET-PAGE-XMP"), { Type: "Metadata", Subtype: "XML" })));
const annot = ctx.obj({ Type: "Annot", Subtype: "Text", Rect: [10, 10, 30, 30], Contents: PDFString.of("note"), T: PDFString.of("SECRET-COMMENTER") });
page.node.set(PDFName.of("Annots"), ctx.obj([ctx.register(annot)]));
// An unreferenced object, as left behind by an earlier save.
ctx.register(ctx.obj({ Author: PDFString.of("SECRET-OLD-REVISION") }));
writeFileSync(new URL("./report.pdf", import.meta.url), await doc.save({ useObjectStreams: false }));
console.log("report.pdf written");
