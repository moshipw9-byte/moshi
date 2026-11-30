// Attachments (BRIEF 9): type checks, hidden-detail removal, encryption in chunks, upload and download.
import {
  CHUNK_DATA_BYTES,
  b64uDecode,
  b64uEncode,
  concat,
  deriveFileKeys,
  openChunk,
  randomBytes,
  sealChunk,
  wipe,
  type FileRef,
} from "../../crypto/index.ts";
import * as api from "./api.ts";
import { cleanImage } from "./clean-image.ts";
import { loadChunk, UpdatedError } from "./sentence.ts";

/** At most 10 chunks per message (BRIEF 7.1), so at most 10 x CHUNK_DATA_BYTES of file data. */
export const MAX_CHUNKS = 10;
export const MAX_TOTAL_BYTES = MAX_CHUNKS * CHUNK_DATA_BYTES;
export const MAX_NAME_CHARS = 120;

export type Kind = "jpeg" | "png" | "webp" | "pdf" | "text" | "docx" | "xlsx" | "odt";

export const MIME: Record<Kind, string> = {
  jpeg: "image/jpeg",
  png: "image/png",
  webp: "image/webp",
  pdf: "application/pdf",
  text: "text/plain",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  odt: "application/vnd.oasis.opendocument.text",
};

/** Accepted in the file picker. The real check is on the file's bytes. */
export const ACCEPT = [".jpg", ".jpeg", ".png", ".webp", ".pdf", ".txt", ".docx", ".xlsx", ".odt", ...Object.values(MIME)].join(",");

export type Refusal = "type" | "too_large" | "empty" | "encrypted" | "macro" | "broken" | "too_many" | "updated";

export class FileRefused extends Error {
  constructor(public reason: Refusal) {
    super(reason);
  }
}

/** A cleaned file, ready to be encrypted. Lives only in memory. */
export interface Prepared {
  id: number;
  name: string;
  kind: Kind;
  type: string;
  data: Uint8Array;
}

const startsWith = (b: Uint8Array, sig: number[], at = 0) => sig.every((x, i) => b[at + i] === x);

/** Work out the type from the bytes, never from the name or the browser's guess alone. */
async function detect(bytes: Uint8Array, file: File): Promise<Kind> {
  if (startsWith(bytes, [0xff, 0xd8, 0xff])) return "jpeg";
  if (startsWith(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return "png";
  if (startsWith(bytes, [0x52, 0x49, 0x46, 0x46]) && startsWith(bytes, [0x57, 0x45, 0x42, 0x50], 8)) return "webp";
  if (startsWith(bytes, [0x25, 0x50, 0x44, 0x46, 0x2d])) return "pdf";
  if (startsWith(bytes, [0x50, 0x4b, 0x03, 0x04])) {
    const { detectOffice, OfficeError } = await loadChunk(() => import("./clean-office.ts"));
    try {
      const kind = await detectOffice(bytes);
      if (kind) return kind;
    } catch (e) {
      if (e instanceof OfficeError) throw new FileRefused(e.reason === "too_large" ? "too_large" : "broken");
      throw e;
    }
    throw new FileRefused("type");
  }
  const looksText = file.type === "text/plain" || /\.txt$/i.test(file.name);
  if (looksText && !bytes.includes(0)) {
    try {
      new TextDecoder("utf-8", { fatal: true }).decode(bytes);
      return "text";
    } catch {
      /* not UTF-8 */
    }
  }
  throw new FileRefused("type");
}

/** Strip any folder part, control characters and direction overrides; keep the name short. */
export function safeName(name: string, kind: Kind): string {
  let n = name.split(/[\\/]/).pop() ?? "";
  n = n.replace(/[\u0000-\u001f\u007f‎‏‪-‮⁦-⁩]/g, "").trim();
  if (!n) n = "file";
  const ext = { jpeg: ".jpg", png: ".png", webp: ".webp", pdf: ".pdf", text: ".txt", docx: ".docx", xlsx: ".xlsx", odt: ".odt" }[kind];
  if (!n.toLowerCase().endsWith(ext) && !(kind === "jpeg" && /\.jpe?g$/i.test(n))) n += ext;
  if ([...n].length > MAX_NAME_CHARS) n = [...n].slice(0, MAX_NAME_CHARS - ext.length).join("") + ext;
  return n;
}

let nextId = 1;

/** Read, check and clean one file. */
export async function prepare(file: File): Promise<Prepared> {
  if (file.size === 0) throw new FileRefused("empty");
  // Office files can grow a little when rebuilt; refuse clearly oversized input early.
  if (file.size > MAX_TOTAL_BYTES * 2) throw new FileRefused("too_large");
  const bytes = new Uint8Array(await file.arrayBuffer());
  const kind = await detect(bytes, file);
  let data: Uint8Array;
  let type = MIME[kind];
  try {
    if (kind === "jpeg" || kind === "png" || kind === "webp") {
      const out = await cleanImage(bytes, MIME[kind]);
      data = out.data;
      type = out.type;
    } else if (kind === "pdf") {
      const { cleanPdf, EncryptedPdfError } = await loadChunk(() => import("./clean-pdf.ts"));
      try {
        data = await cleanPdf(bytes);
      } catch (e) {
        if (e instanceof EncryptedPdfError) throw new FileRefused("encrypted");
        throw e;
      }
    } else if (kind === "docx" || kind === "xlsx" || kind === "odt") {
      const { cleanOffice, OfficeError } = await loadChunk(() => import("./clean-office.ts"));
      try {
        data = cleanOffice(bytes, kind);
      } catch (e) {
        if (e instanceof OfficeError) throw new FileRefused(e.reason);
        throw e;
      }
    } else {
      data = bytes.slice();
    }
  } catch (e) {
    if (e instanceof FileRefused) throw e;
    if (e instanceof UpdatedError) throw new FileRefused("updated");
    throw new FileRefused("broken");
  } finally {
    wipe(bytes);
  }
  const finalKind: Kind = type === "image/png" && kind === "webp" ? "png" : kind;
  return { id: nextId++, name: safeName(file.name, finalKind), kind: finalKind, type, data };
}

export function chunkCount(size: number): number {
  return Math.max(1, Math.ceil(size / CHUNK_DATA_BYTES));
}

export function totalChunks(files: Prepared[]): number {
  return files.reduce((n, f) => n + chunkCount(f.data.length), 0);
}

// ------------------------------------------------------------- upload

/** Encrypt and upload every file. Returns the references that go into the plaintext. */
export async function upload(files: Prepared[], progress: (done: number, total: number) => void): Promise<api.Result<FileRef[]>> {
  const total = totalChunks(files);
  if (total > MAX_CHUNKS) throw new FileRefused("too_many");
  const refs: FileRef[] = [];
  let done = 0;
  progress(done, total);
  for (const f of files) {
    const fileKey = randomBytes(32);
    const keys = await deriveFileKeys(fileKey);
    const ids: string[] = [];
    try {
      const n = chunkCount(f.data.length);
      for (let i = 0; i < n; i++) {
        const piece = f.data.subarray(i * CHUNK_DATA_BYTES, Math.min(f.data.length, (i + 1) * CHUNK_DATA_BYTES));
        const sealed = await sealChunk(keys, i, piece);
        const res = await api.postBlob(sealed);
        if (!res.ok) return res;
        ids.push(res.value);
        progress(++done, total);
      }
      refs.push({ blob: ids.join("."), name: f.name, type: f.type, size: f.data.length, chunks: n, key: b64uEncode(fileKey) });
    } finally {
      wipe(fileKey, keys.keyA);
    }
  }
  return { ok: true, value: refs };
}

// ----------------------------------------------------------- download

export interface Received {
  name: string;
  type: string;
  size: number;
  blob: Blob;
}

/** Download and decrypt one file. Any mismatch in count, order or size fails. */
export async function download(ref: FileRef): Promise<api.Result<Received>> {
  const ids = ref.blob.split(".");
  if (ids.length !== ref.chunks || ref.chunks < 1 || ref.chunks > MAX_CHUNKS) return { ok: false, error: "server" };
  const fileKey = b64uDecode(ref.key);
  const keys = await deriveFileKeys(fileKey);
  const parts: Uint8Array[] = [];
  try {
    for (let i = 0; i < ids.length; i++) {
      const res = await api.getBlob(ids[i]!);
      if (!res.ok) return res;
      parts.push(await openChunk(keys, i, res.value));
    }
    const data = concat(...parts);
    if (data.length !== ref.size) return { ok: false, error: "server" };
    const allowed = Object.values(MIME).includes(ref.type) || ref.type === "image/png";
    const type = allowed ? ref.type : "application/octet-stream";
    const blob = new Blob([data as BlobPart], { type });
    wipe(data, ...parts);
    return { ok: true, value: { name: ref.name, type, size: ref.size, blob } };
  } catch {
    return { ok: false, error: "server" };
  } finally {
    wipe(fileKey, keys.keyA);
  }
}

/** Hand a file to the browser to save. The blob: URL is revoked straight afterwards (BRIEF 9). */
export function saveToDevice(f: Received): void {
  const url = URL.createObjectURL(f.blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = f.name;
  a.rel = "noopener";
  document.body.append(a);
  a.click();
  a.remove();
  // Some browsers start the download asynchronously; give them a moment before revoking.
  setTimeout(() => URL.revokeObjectURL(url), 250);
}

export function formatSize(bytes: number, locale: string): string {
  const fmt = new Intl.NumberFormat(locale, { maximumFractionDigits: 1 });
  if (bytes < 1024 * 1024) return `${fmt.format(Math.max(1, Math.round(bytes / 1024)))} KB`;
  return `${fmt.format(bytes / (1024 * 1024))} MB`;
}
