// DOCX, XLSX and ODT cleaning (BRIEF 9). Loaded only when such a file is attached.
// These formats are zip archives of XML files. The cleaner rewrites them:
//  - document properties (author, last editor, company, manager, title, custom fields) emptied;
//  - comments: author names, initials and dates removed, and the comment text emptied;
//  - tracked changes: author names and dates removed (the changes themselves stay);
//  - people lists (Word and Excel), Excel's saved folder path, Word's template path and
//    LibreOffice's printer settings removed: they often contain user names;
//  - the zip is rebuilt with a fixed timestamp on every entry.
// Words written in the body of the document are not changed.
import { strFromU8, strToU8, unzipSync, zipSync, type Unzipped, type Zippable } from "fflate";

export type OfficeKind = "docx" | "xlsx" | "odt";

export class OfficeError extends Error {
  constructor(public reason: "macro" | "too_large" | "broken") {
    super(reason);
  }
}

const MAX_UNPACKED = 64 * 1024 * 1024;
const MAX_ENTRY = 32 * 1024 * 1024;
/** 1 January 1980, the earliest date a zip entry can hold. */
const FIXED_MTIME = new Date(1980, 0, 1, 0, 0, 0);

const XML = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
const EMPTY_CORE =
  XML +
  '<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:dcmitype="http://purl.org/dc/dcmitype/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"></cp:coreProperties>';
const EMPTY_APP =
  XML +
  '<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties" xmlns:vt="http://schemas.openxmlformats.org/officeDocument/2006/docPropsVTypes"></Properties>';
const EMPTY_CUSTOM =
  XML +
  '<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/custom-properties" xmlns:vt="http://schemas.openxmlformats.org/officeDocument/2006/docPropsVTypes"></Properties>';

/** Detect which office format a zip holds, or null. */
export function detectOffice(bytes: Uint8Array): OfficeKind | null {
  let names: string[];
  let mimetype = "";
  try {
    const files = unzipSync(bytes, {
      filter: (f) => {
        if (f.originalSize > MAX_ENTRY) throw new OfficeError("too_large");
        return f.name === "mimetype";
      },
    });
    mimetype = files.mimetype ? strFromU8(files.mimetype).trim() : "";
    names = listNames(bytes);
  } catch (e) {
    if (e instanceof OfficeError) throw e;
    return null;
  }
  if (mimetype === "application/vnd.oasis.opendocument.text") return "odt";
  if (names.includes("[Content_Types].xml")) {
    if (names.some((n) => n.startsWith("word/"))) return "docx";
    if (names.some((n) => n.startsWith("xl/"))) return "xlsx";
  }
  return null;
}

function listNames(bytes: Uint8Array): string[] {
  const names: string[] = [];
  unzipSync(bytes, {
    filter: (f) => {
      names.push(f.name);
      return false;
    },
  });
  return names;
}

function unpack(bytes: Uint8Array): Unzipped {
  let total = 0;
  try {
    return unzipSync(bytes, {
      filter: (f) => {
        total += f.originalSize;
        if (f.originalSize > MAX_ENTRY || total > MAX_UNPACKED) throw new OfficeError("too_large");
        return true;
      },
    });
  } catch (e) {
    if (e instanceof OfficeError) throw e;
    throw new OfficeError("broken");
  }
}

const isXml = (name: string) => /\.(xml|rels)$/i.test(name);

/** Attributes that name or identify a person, emptied wherever they appear in OOXML parts. */
const OOXML_PERSON_ATTRS = /\s((?:w:|w15:|w16cex:|x:|x15:|xr:)?(?:author|initials|userId|userName|providerId))="[^"]*"/g;
/** displayName also names Excel tables, where it must stay; it is emptied only in people lists. */
const PEOPLE_PART = /^(word\/people\.xml|xl\/persons\/[^/]+\.xml)$/;
/** Dates on comments and tracked changes. They are optional, so they are removed. */
const OOXML_DATE_ATTRS = /\s(?:w:date|w16cex:dateUtc|dT)="[^"]*"/g;

function cleanOoxmlPart(name: string, xml: string, kind: "docx" | "xlsx"): string {
  let s = xml.replace(OOXML_PERSON_ATTRS, ' $1=""').replace(OOXML_DATE_ATTRS, "");
  if (PEOPLE_PART.test(name)) s = s.replace(/\s((?:\w+:)?displayName)="[^"]*"/g, ' $1=""');
  if (kind === "docx") {
    if (/^word\/comments\.xml$/.test(name)) {
      // Keep each comment (its id is referenced from the document) but empty its text.
      s = s.replace(/(<w:comment\b[^>]*>)[\s\S]*?(<\/w:comment>)/g, "$1<w:p/>$2");
    }
    if (name === "word/settings.xml") {
      s = s.replace(/<w:attachedTemplate\b[^>]*\/>/g, "");
    }
    if (name === "word/_rels/settings.xml.rels") {
      // Template paths look like file:///C:/Users/<name>/...
      s = s.replace(/<Relationship\b[^>]*attachedTemplate[^>]*\/>/g, "");
    }
  } else {
    if (/^xl\/comments\d*\.xml$/.test(name)) {
      s = s.replace(/<author>[\s\S]*?<\/author>/g, "<author></author>");
      s = s.replace(/(<comment\b[^>]*>)[\s\S]*?(<\/comment>)/g, "$1<text><t></t></text>$2");
    }
    if (/^xl\/threadedComments\/[^/]+\.xml$/.test(name)) {
      s = s.replace(/<text>[\s\S]*?<\/text>/g, "<text></text>");
      s = s.replace(/<mentions>[\s\S]*?<\/mentions>/g, "");
    }
    if (name === "xl/workbook.xml") {
      // Excel saves the folder the file was saved in, often C:\Users\<name>\...
      s = s.replace(/(<x15ac:absPath\b[^>]*\burl=")[^"]*(")/g, "$1$2");
    }
  }
  return s;
}

function cleanOdtPart(name: string, xml: string): string {
  let s = xml;
  if (name === "meta.xml") {
    const version = /office:version="([^"]*)"/.exec(s)?.[1] ?? "1.2";
    return (
      '<?xml version="1.0" encoding="UTF-8"?>\n' +
      `<office:document-meta xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:meta="urn:oasis:names:tc:opendocument:xmlns:meta:1.0" xmlns:dc="http://purl.org/dc/elements/1.1/" office:version="${version}"><office:meta></office:meta></office:document-meta>`
    );
  }
  // Comment and tracked-change authors and dates.
  s = s.replace(/<dc:creator>[\s\S]*?<\/dc:creator>/g, "<dc:creator></dc:creator>");
  s = s.replace(/<dc:date>[\s\S]*?<\/dc:date>/g, "");
  s = s.replace(/<meta:creator-initials>[\s\S]*?<\/meta:creator-initials>/g, "");
  // Comment text.
  s = s.replace(/(<office:annotation\b[^>]*>)([\s\S]*?)(<\/office:annotation>)/g, (_m, open: string, body: string, close: string) => {
    const kept = body.replace(/<text:(p|list)\b[\s\S]*?<\/text:\1>/g, "").replace(/<text:p\b[^>]*\/>/g, "");
    return `${open}${kept}<text:p/>${close}`;
  });
  if (name === "settings.xml") {
    // Printer names and the printer set-up block can name the computer and its owner.
    s = s.replace(/(<config:config-item\b[^>]*config:name="(?:PrinterName|PrinterSetup)"[^>]*>)[\s\S]*?(<\/config:config-item>)/g, "$1$2");
  }
  return s;
}

export function cleanOffice(bytes: Uint8Array, kind: OfficeKind): Uint8Array {
  const files = unpack(bytes);
  const names = Object.keys(files);
  if (names.some((n) => /vbaProject\.bin$/i.test(n) || /^Basic\//.test(n))) throw new OfficeError("macro");

  const out: Zippable = {};
  if (kind === "odt") {
    // The ODF rule: "mimetype" first, stored without compression.
    if (!files.mimetype) throw new OfficeError("broken");
    out.mimetype = [files.mimetype, { level: 0, mtime: FIXED_MTIME }];
  }
  for (const name of names) {
    if (kind === "odt" && name === "mimetype") continue;
    let data = files[name]!;
    if (kind !== "odt") {
      if (name === "docProps/core.xml") data = strToU8(EMPTY_CORE);
      else if (name === "docProps/app.xml") data = strToU8(EMPTY_APP);
      else if (name === "docProps/custom.xml") data = strToU8(EMPTY_CUSTOM);
      else if (isXml(name)) data = strToU8(cleanOoxmlPart(name, strFromU8(data), kind));
    } else if (isXml(name)) {
      data = strToU8(cleanOdtPart(name, strFromU8(data)));
    }
    out[name] = [data, { level: 6, mtime: FIXED_MTIME }];
  }
  return zipSync(out);
}
