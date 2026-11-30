// Moshi client. One page at "/": screens are shown and hidden in place, so the URL,
// the history and the title never change (BRIEF 10). Nothing is written to the device.
import {
  KIND_DECOY,
  KIND_MESSAGE,
  MAX_TEXT_CHARS,
  b64uDecode,
  b64uEncode,
  decodePlaintext,
  normaliseSentence,
  encodePlaintext,
  newKillToken,
  openEnvelope,
  sealEnvelope,
  tokenHash,
  wipe,
  wipeKeys,
  type Plaintext,
  type SlotKeys,
} from "../../crypto/index.ts";
import * as api from "./api.ts";
import * as files from "./files.ts";
import * as i18n from "./i18n.ts";
import { KdfError, keysFromSentence, wasmAvailable } from "./kdf.ts";
import { UpdatedError, check, checkTyped, generateSentence, type Verdict } from "./sentence.ts";

declare const __API_ORIGIN__: string;
declare const __ONION__: string;

const LEAVE_URL = "https://www.bbc.com/weather";
const TTLS = [600, 3600, 86400, 604800, 2592000] as const;
const DEFAULT_TTL = 86400;

type Screen = "home" | "safety" | "write" | "sentence" | "decoy" | "sent" | "collect" | "read" | "reply" | "nothing" | "nowasm";

// ------------------------------------------------------------------ state
// Everything sensitive lives in these variables and in form fields, and nowhere else.

interface Draft {
  text: string;
  ttl: number;
  files: files.Prepared[];
  /** Optional decoy (BRIEF 8): its sentence and the harmless note it shows. */
  decoy?: { sentence: string; note: string };
}

type Which = "post" | "reply" | "decoy";
const FIELD: Record<Which, string> = { post: "sentence", reply: "reply-next", decoy: "decoy-sentence" };
const METER: Record<Which, string> = { post: "", reply: "reply-", decoy: "decoy-" };
/** Paired slot reference carried inside a plaintext: "<locator>.<kill token>" (DECISIONS.md D-053). */
const KILL_REF = /^([A-Za-z0-9_-]{43})\.([A-Za-z0-9_-]{43})$/;

interface Session {
  /** The sentence the message was collected with. */
  sentence: string;
  keys: SlotKeys;
  message: Plaintext;
  locator: string;
  /** Downloaded files, in the order of message.files; null while missing. */
  received: (files.Received | null)[];
  /** Whether the server copy has been destroyed. */
  burned: boolean;
  /** The kill request for a paired slot, which must finish before this slot is burned. */
  killing: Promise<void>;
  /** blob: URL of an image being viewed, revoked when hidden. */
  viewUrl?: string;
}

let draft: Draft = { text: "", ttl: DEFAULT_TTL, files: [] };
let preparing = 0;
/** The last generated sentence on each sentence screen, to tell generated from typed. */
const generated: Record<Which, string> = { post: "", reply: "", decoy: "" };
let lastDecoySentence = "";
/** The collect text that has already been questioned once; pressing Open again tries it as it is. */
let checkedText = "";
let lastSentSentence = "";
let session: Session | null = null;
let busy = false;

// -------------------------------------------------------------------- DOM

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const screens = () => document.querySelectorAll<HTMLElement>("section[data-screen]");
let currentScreen: Screen = "home";

function show(name: Screen): void {
  currentScreen = name;
  let section: HTMLElement | null = null;
  screens().forEach((s) => {
    const on = s.dataset.screen === name;
    s.hidden = !on;
    if (on) section = s;
  });
  const sec = section as HTMLElement | null;
  const backTo = sec?.dataset.backTo;
  const backLabel = i18n.t(sec?.dataset.backLabel ?? "app.back");
  document.querySelectorAll<HTMLButtonElement>("[data-back]").forEach((b) => {
    b.hidden = !backTo;
    b.textContent = backLabel;
    b.dataset.target = backTo ?? "";
  });
  if (backTo) document.body.dataset.hasBack = "";
  else delete document.body.dataset.hasBack;
  setStatus("");
  window.scrollTo(0, 0);
  sec?.querySelector<HTMLElement>("h1")?.focus({ preventScroll: true });
}

function setStatus(text: string): void {
  $("status").textContent = text;
}

function setError(id: string, text: string): void {
  $(id).textContent = text;
}

/** Set a button's visible label without removing its icon. */
function setLabel(button: HTMLElement, text: string): void {
  (button.querySelector<HTMLElement>("[data-label]") ?? button).textContent = text;
}

function icon(name: string): SVGSVGElement {
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  svg.setAttribute("class", "icon");
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("focusable", "false");
  const use = document.createElementNS(ns, "use");
  use.setAttribute("href", `#i-${name}`);
  svg.append(use);
  return svg;
}

function setBusy(button: HTMLButtonElement, on: boolean, labelKey: string, busyKey: string): void {
  busy = on;
  button.disabled = on;
  button.setAttribute("aria-busy", String(on));
  setLabel(button, i18n.t(on ? busyKey : labelKey));
  setStatus(on ? i18n.t(busyKey) : "");
}

function errorText(e: api.Failure | "memory" | "failed"): string {
  switch (e) {
    case "rate_limited":
      return i18n.t("error.rate_limited");
    case "network":
      return i18n.t("error.network");
    case "occupied":
      return i18n.t("error.occupied");
    case "memory":
      return i18n.t("error.memory");
    default:
      return i18n.t("error.server");
  }
}

function chars(s: string): number {
  return [...s].length;
}

function fillTtl(select: HTMLSelectElement, value: number): void {
  select.replaceChildren(
    ...TTLS.map((s) => {
      const o = document.createElement("option");
      o.value = String(s);
      o.textContent = i18n.t(`ttl.${s}`);
      o.selected = s === value;
      return o;
    }),
  );
}

function formatExpiry(ms: number): string {
  // English uses British conventions (BRIEF: UK English): "Monday 30 November at 16:45".
  const locale = i18n.code() === "en" ? "en-GB" : i18n.code();
  return new Intl.DateTimeFormat(locale, {
    weekday: "long",
    day: "numeric",
    month: "long",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).format(new Date(ms));
}

function siteName(): string {
  return __API_ORIGIN__ ? new URL(__API_ORIGIN__).host : location.host;
}

// -------------------------------------------------------------- wipe all

/** Clear every sensitive value held by the page. Used by Leave now, Done and Close and forget. */
function forgetEverything(opts: { keepServerCopy?: boolean } = {}): void {
  if (session) {
    // Leaving early must not leave the message waiting on the server.
    if (!session.burned && !opts.keepServerCopy) void api.burnSlot(session.locator, b64uEncode(session.keys.burn));
    if (session.viewUrl) URL.revokeObjectURL(session.viewUrl);
    wipeKeys(session.keys);
    session = null;
  }
  for (const f of draft.files) wipe(f.data);
  draft = { text: "", ttl: DEFAULT_TTL, files: [] };
  $("file-list").replaceChildren();
  $("read-file-list").replaceChildren();
  $("files-total").textContent = "";
  $("files-status").textContent = "";
  setError("files-error", "");
  generated.post = "";
  generated.reply = "";
  generated.decoy = "";
  lastSentSentence = "";
  lastDecoySentence = "";
  checkedText = "";
  $("collect-check").hidden = true;
  $("decoy-status").hidden = true;
  $("decoy-link").hidden = false;
  document.querySelectorAll<HTMLTextAreaElement | HTMLInputElement>("textarea, input[type=text]").forEach((f) => {
    f.value = "";
  });
  document.querySelectorAll<HTMLElement>("[data-sensitive], .sentence-box").forEach((el) => {
    el.textContent = "";
  });
  ["write-error", "sentence-error", "collect-error", "reply-error", "copy-status"].forEach((id) => setError(id, ""));
}

function leaveNow(): void {
  forgetEverything();
  document.body.replaceChildren();
  document.title = "";
  // Replace this page's history entry so Back does not return here.
  location.replace(LEAVE_URL);
}

// ------------------------------------------------------------------- meter

function renderMeter(prefix: string, v: Verdict | null, checking = false): void {
  const meter = $(prefix + "meter");
  const word = $(prefix + "meter-word");
  const text = $(prefix + "meter-text");
  if (checking) {
    text.textContent = i18n.t("meter.checking");
    return;
  }
  if (v?.reason === "unavailable" || v?.reason === "updated") {
    meter.dataset.level = "0";
    word.textContent = "";
    text.textContent = i18n.t(v.reason === "updated" ? "error.updated" : "error.network");
    return;
  }
  if (!v || v.level === 0) {
    meter.dataset.level = "0";
    word.textContent = "";
    text.textContent = "";
    return;
  }
  meter.dataset.level = String(v.level);
  word.textContent = i18n.t(v.level === 4 ? "meter.strong" : v.level === 3 ? "meter.fair" : "meter.weak");
  const msg =
    v.reason === "generated"
      ? i18n.t("sentence.generated_note")
      : v.reason === "strong"
        ? i18n.t("meter.strong_typed", { count: v.count })
        : v.reason === "too_few_words"
          ? i18n.t("meter.too_few_words", { count: v.count })
          : v.reason === "known_phrase"
            ? i18n.t("meter.known_phrase")
            : i18n.t("meter.too_guessable");
  // The bar and word are hidden from screen readers; they hear the level in the text instead.
  const level = document.createElement("span");
  level.className = "visually-hidden";
  level.textContent = `${word.textContent}. `;
  text.replaceChildren(level, msg);
}

async function assess(field: HTMLTextAreaElement, which: Which): Promise<Verdict> {
  const value = field.value;
  const isGenerated = generated[which] !== "" && value.trim() === generated[which];
  return check(value, { generated: isGenerated, english: i18n.code() === "en" });
}

function debounce(fn: () => void, ms: number): () => void {
  let h: ReturnType<typeof setTimeout> | undefined;
  return () => {
    clearTimeout(h);
    h = setTimeout(fn, ms);
  };
}

async function suggest(which: Which): Promise<void> {
  const field = $<HTMLTextAreaElement>(FIELD[which]);
  generated[which] = await generateSentence();
  field.value = generated[which];
  renderMeter(METER[which], await assess(field, which));
  $("sentence-english").hidden = i18n.code() === "en";
}

// --------------------------------------------------------------- posting

async function seal(
  keys: SlotKeys,
  plaintext: Plaintext,
  ttl: number,
  blobs: string[] = [],
  kind: typeof KIND_MESSAGE | typeof KIND_DECOY = KIND_MESSAGE,
  killToken?: Uint8Array,
): Promise<api.Result<null>> {
  const pt = encodePlaintext(plaintext);
  // Without a decoy, nobody ever learns this slot's kill token: it is made and thrown away.
  const kill = killToken ?? newKillToken();
  try {
    const envelope = await sealEnvelope(keys, kind, pt);
    return await api.postSlot(b64uEncode(keys.locator), {
      envelope: b64uEncode(envelope),
      burn_hash: await tokenHash(keys.burn),
      kill_hash: await tokenHash(kill),
      ttl,
      blobs,
    });
  } finally {
    wipe(pt);
    if (!killToken) wipe(kill);
  }
}

const killRef = (locator: Uint8Array, token: Uint8Array) => `${b64uEncode(locator)}.${b64uEncode(token)}`;

async function onSend(): Promise<void> {
  if (busy) return;
  const button = $<HTMLButtonElement>("send");
  const field = $<HTMLTextAreaElement>("sentence");
  setError("sentence-error", "");
  const verdict = await assess(field, "post");
  renderMeter("", verdict);
  if (!verdict.ok) {
    setError("sentence-error", $("meter-text").lastChild?.textContent ?? "");
    field.focus();
    return;
  }
  const sentence = field.value;
  const decoy = draft.decoy;
  if (decoy && normaliseSentence(decoy.sentence) === normaliseSentence(sentence)) {
    setError("sentence-error", i18n.t("decoy.same"));
    return;
  }
  setBusy(button, true, "sentence.send", "sentence.working");
  let keys: SlotKeys | undefined;
  let dkeys: SlotKeys | undefined;
  const killReal = newKillToken();
  const killDecoy = newKillToken();
  try {
    keys = await keysFromSentence(sentence);
    if (decoy) dkeys = await keysFromSentence(decoy.sentence);
    // Files go up first, so that the slot lists them and destroys them with the message.
    let refs: import("../../crypto/index.ts").FileRef[] = [];
    if (draft.files.length) {
      const up = await files.upload(draft.files, (done, total) => {
        setLabel(button, i18n.t("sentence.uploading", { done, total }));
        setStatus(i18n.t("sentence.uploading", { done, total }));
      });
      if (!up.ok) {
        setError("sentence-error", errorText(up.error));
        return;
      }
      refs = up.value;
    }
    const blobs = refs.flatMap((r) => r.blob.split("."));
    // BRIEF 8: the decoy carries the real slot's kill reference, and the real message carries the decoy's.
    // The decoy goes up first; if the real message then fails, the decoy is killed again.
    if (decoy && dkeys) {
      const dres = await seal(dkeys, { v: 1, text: decoy.note, kill: killRef(keys.locator, killReal) }, draft.ttl, [], KIND_DECOY, killDecoy);
      if (!dres.ok) {
        setError("sentence-error", errorText(dres.error));
        return;
      }
    }
    const res = await seal(
      keys,
      { v: 1, text: draft.text, files: refs, kill: dkeys ? killRef(dkeys.locator, killDecoy) : undefined },
      draft.ttl,
      blobs,
      KIND_MESSAGE,
      killReal,
    );
    for (const r of refs) r.key = "";
    if (!res.ok) {
      if (dkeys) void api.killSlot(b64uEncode(dkeys.locator), b64uEncode(killDecoy));
      setError("sentence-error", errorText(res.error));
      return;
    }
    lastDecoySentence = decoy?.sentence ?? "";
    const expires = Date.now() + draft.ttl * 1000;
    lastSentSentence = sentence;
    for (const f of draft.files) wipe(f.data);
    draft = { text: "", ttl: DEFAULT_TTL, files: [] };
    renderDraftFiles();
    clearDecoy();
    $<HTMLTextAreaElement>("msg").value = "";
    field.value = "";
    generated.post = "";
    showSent({ expires, reply: false, nextSentence: "" });
  } catch (e) {
    setError("sentence-error", errorText(e instanceof KdfError ? e.kind : "failed"));
  } finally {
    wipeKeys(keys);
    wipeKeys(dkeys);
    wipe(killReal, killDecoy);
    setBusy(button, false, "sentence.send", "sentence.working");
  }
}

// ------------------------------------------------------------------ decoy

async function enterDecoy(): Promise<void> {
  setError("decoy-error", "");
  $<HTMLTextAreaElement>("decoy-note").value = draft.decoy?.note ?? $<HTMLTextAreaElement>("decoy-note").value;
  show("decoy");
  if (!$<HTMLTextAreaElement>("decoy-sentence").value) await suggest("decoy");
}

async function onDecoySave(): Promise<void> {
  const field = $<HTMLTextAreaElement>("decoy-sentence");
  const note = $<HTMLTextAreaElement>("decoy-note").value;
  setError("decoy-error", "");
  const verdict = await assess(field, "decoy");
  renderMeter(METER.decoy, verdict);
  if (!verdict.ok) {
    setError("decoy-error", $("decoy-meter-text").lastChild?.textContent ?? "");
    return field.focus();
  }
  if (normaliseSentence(field.value) === normaliseSentence($<HTMLTextAreaElement>("sentence").value)) {
    setError("decoy-error", i18n.t("decoy.same"));
    return field.focus();
  }
  if (!note.trim()) {
    setError("decoy-error", i18n.t("decoy.note_empty"));
    return $("decoy-note").focus();
  }
  if (chars(note) > MAX_TEXT_CHARS) {
    return setError("decoy-error", i18n.t("write.too_long", { over: chars(note) - MAX_TEXT_CHARS }));
  }
  draft.decoy = { sentence: field.value.trim(), note };
  renderDecoyStatus();
  show("sentence");
}

function clearDecoy(): void {
  draft.decoy = undefined;
  generated.decoy = "";
  $<HTMLTextAreaElement>("decoy-sentence").value = "";
  $<HTMLTextAreaElement>("decoy-note").value = "";
  renderDecoyStatus();
}

function renderDecoyStatus(): void {
  $("decoy-status").hidden = !draft.decoy;
  $("decoy-link").hidden = !!draft.decoy;
}

function showSent(opts: { expires: number; reply: boolean; nextSentence: string }): void {
  $("sent-lead").textContent = i18n.t(opts.reply ? "sent.reply_lead" : "sent.lead");
  $("sent-expires").textContent = formatExpiry(opts.expires);
  $("sent-tell").hidden = opts.reply;
  // For a reply, the own-collection warning sits on its own; for a first message it is step 3.
  $("sent-own").hidden = !opts.reply;
  $("sent-steps").hidden = !opts.reply;
  $("sent-tell-body").textContent = i18n.t("sent.tell_body", { domain: siteName() });
  const toggle = $<HTMLButtonElement>("sent-toggle");
  toggle.textContent = i18n.t("sent.show_sentence");
  toggle.setAttribute("aria-expanded", "false");
  $("sent-sentences").hidden = true;
  $("sent-sentence").textContent = "";
  $("sent-decoy-sentence").textContent = "";
  $("sent-decoy-step").hidden = opts.reply || !lastDecoySentence;
  $("sent-last-num").textContent = !opts.reply && lastDecoySentence ? "4" : "3";
  $("sent-step-2").hidden = !opts.nextSentence;
  $("sent-next-sentence").textContent = opts.nextSentence;
  show("sent");
  const smoke = document.querySelector<SVGElement>(".sent-smoke");
  smoke?.classList.remove("rising");
  void smoke?.getBoundingClientRect();
  smoke?.classList.add("rising");
}

// ------------------------------------------------------------- collecting

async function onOpen(): Promise<void> {
  if (busy) return;
  const button = $<HTMLButtonElement>("open");
  const field = $<HTMLTextAreaElement>("collect-sentence");
  setError("collect-error", "");
  if (!field.value.trim()) {
    setError("collect-error", i18n.t("collect.empty"));
    field.focus();
    return;
  }
  const sentence = field.value;
  // Look for typing mistakes before any attempt (DECISIONS.md D-062). A second press with the
  // same text means "try it as it is".
  const typed = checkTyped(sentence);
  const listEl = $("collect-check-list");
  if ((typed.suspects.length || typed.count) && checkedText !== sentence) {
    checkedText = sentence;
    listEl.replaceChildren(
      ...[
        ...typed.suspects.map((s) =>
          s.suggestion
            ? i18n.t("collect.check_suggest", { word: s.word, suggestion: s.suggestion })
            : i18n.t("collect.check_word", { word: s.word }),
        ),
        ...(typed.count ? [i18n.t("collect.check_count", { count: typed.count })] : []),
      ].map((t) => {
        const li = document.createElement("li");
        li.textContent = t;
        return li;
      }),
    );
    $("collect-check").hidden = false;
    field.focus();
    return;
  }
  $("collect-check").hidden = true;
  listEl.replaceChildren();
  // Try the cleaned form first (stray full stops and quotes removed); if it differs from what was
  // typed and finds nothing, try exactly what was typed. A miss opens and destroys nothing.
  const candidates = typed.cleaned && typed.cleaned !== normaliseSentence(sentence) ? [typed.cleaned, sentence] : [sentence];
  setBusy(button, true, "collect.open", "collect.working");
  let keys: SlotKeys | undefined;
  let keep = false;
  try {
    let res: api.Result<string> = { ok: false, error: "not_found" };
    let locator = "";
    for (const candidate of candidates) {
      wipeKeys(keys);
      keys = await keysFromSentence(candidate);
      locator = b64uEncode(keys.locator);
      res = await api.getSlot(locator);
      if (res.ok || res.error !== "not_found") break;
    }
    if (!keys) return;
    if (!res.ok) {
      // The typed sentence stays in the field, so the person can compare it with what they were told.
      if (res.error === "not_found") show("nothing");
      else setError("collect-error", res.error === "server" ? i18n.t("error.collect_failed") : errorText(res.error));
      return;
    }
    let message: Plaintext;
    let envelope: Uint8Array | undefined;
    try {
      envelope = b64uDecode(res.value);
      const opened = await openEnvelope(keys, envelope);
      message = decodePlaintext(opened.plaintext);
      wipe(opened.plaintext);
    } catch {
      // Not decryptable with this sentence: show the same screen as every other failure.
      show("nothing");
      return;
    } finally {
      wipe(envelope);
    }
    field.value = "";
    // A paired slot (BRIEF 8): collecting either one kills the other, before this one is burned.
    const pair = message.kill ? KILL_REF.exec(message.kill) : null;
    const killing = pair ? api.killSlot(pair[1]!, pair[2]!) : Promise.resolve();
    session = { sentence, keys, message, locator, received: (message.files ?? []).map(() => null), burned: false, killing };
    keep = true;
    showRead();
    // Files are downloaded and decrypted first; only then is the server copy destroyed (BRIEF 3).
    void fetchFiles();
  } catch (e) {
    setError("collect-error", e instanceof KdfError && e.kind === "memory" ? i18n.t("error.memory") : i18n.t("error.collect_failed"));
  } finally {
    if (!keep) wipeKeys(keys);
    setBusy(button, false, "collect.open", "collect.working");
  }
}

function showRead(): void {
  if (!session) return show("home");
  $("read-text").textContent = session.message.text;
  const next = session.message.next_sentence ?? "";
  $("read-next").hidden = !next;
  $("read-next-sentence").textContent = next;
  $("copy-status").textContent = "";
  renderReadFiles();
  show("read");
}

async function burnNow(): Promise<void> {
  if (!session || session.burned) return;
  session.burned = true;
  await session.killing;
  await api.burnSlot(session.locator, b64uEncode(session.keys.burn));
}

async function fetchFiles(): Promise<void> {
  const s = session;
  if (!s) return;
  const refs = s.message.files ?? [];
  if (refs.length) $("read-files-status").textContent = i18n.t("read.files_loading");
  for (let i = 0; i < refs.length; i++) {
    if (s.received[i]) continue;
    const res = await files.download(refs[i]!);
    if (session !== s) return;
    if (res.ok) s.received[i] = res.value;
    renderReadFiles();
  }
  $("read-files-status").textContent = "";
  // The server copy is not destroyed here: it stays openable for the rest of the 10-minute lock in
  // case this page is lost, and is destroyed by Close and forget, Reply, Leave now, or the lock's end.
}

function renderReadFiles(): void {
  const s = session;
  const list = $("read-file-list");
  const refs = s?.message.files ?? [];
  $("read-files").hidden = refs.length === 0;
  if (!s) return list.replaceChildren();
  list.replaceChildren(
    ...refs.map((ref, i) => {
      const got = s.received[i];
      const li = document.createElement("li");
      li.className = "file-item";
      const head = document.createElement("div");
      head.className = "file-head";
      const name = document.createElement("span");
      name.className = "file-name notranslate";
      name.translate = false;
      name.append(icon(fileIcon(ref.type)), ref.name);
      const size = document.createElement("span");
      size.className = "file-size";
      size.textContent = files.formatSize(ref.size, i18n.code() === "en" ? "en-GB" : i18n.code());
      head.append(name, size);
      li.append(head);
      const actions = document.createElement("div");
      actions.className = "file-actions";
      const viewer = document.createElement("div");
      viewer.className = "viewer notranslate";
      viewer.translate = false;
      viewer.hidden = true;
      if (got) {
        if (got.type.startsWith("image/") || got.type === "text/plain") {
          const view = button("btn secondary", i18n.t("read.view"), "eye");
          view.setAttribute("aria-expanded", "false");
          view.addEventListener("click", async () => {
            const open = viewer.hidden;
            if (s.viewUrl) URL.revokeObjectURL(s.viewUrl);
            s.viewUrl = undefined;
            viewer.replaceChildren();
            if (open) {
              if (got.type === "text/plain") {
                const pre = document.createElement("pre");
                pre.textContent = await got.blob.text();
                viewer.append(pre);
              } else {
                s.viewUrl = URL.createObjectURL(got.blob);
                const img = document.createElement("img");
                img.alt = got.name;
                img.src = s.viewUrl;
                viewer.append(img);
              }
            }
            viewer.hidden = !open;
            setLabel(view, i18n.t(open ? "read.hide" : "read.view"));
            view.setAttribute("aria-expanded", String(open));
          });
          actions.append(view);
        }
        const save = button("btn secondary", i18n.t("read.save"), "download");
        save.addEventListener("click", () => files.saveToDevice(got));
        actions.append(save);
      } else if (!$("read-files-status").textContent) {
        const p = document.createElement("p");
        p.className = "small warn-text";
        p.textContent = i18n.t("read.file_failed");
        const retry = button("btn secondary", i18n.t("read.retry"), "refresh-cw");
        retry.addEventListener("click", () => void fetchFiles());
        li.append(p);
        actions.append(retry);
      }
      li.append(actions, viewer);
      return li;
    }),
  );
}

function button(cls: string, label: string, iconName?: string): HTMLButtonElement {
  const b = document.createElement("button");
  b.type = "button";
  b.className = cls;
  const span = document.createElement("span");
  span.dataset.label = "";
  span.textContent = label;
  if (iconName) b.append(icon(iconName));
  b.append(span);
  return b;
}

function fileIcon(type: string): string {
  if (type.startsWith("image/")) return "image";
  if (type.includes("spreadsheet")) return "file-spreadsheet";
  return "file-text";
}

// ------------------------------------------------------------- write files

function noteKey(kind: files.Kind): string {
  if (kind === "jpeg" || kind === "png" || kind === "webp") return "safety.files_note_image";
  if (kind === "pdf") return "safety.files_note_pdf";
  if (kind === "text") return "safety.files_note_text";
  return "safety.files_note_office";
}

function renderDraftFiles(): void {
  const locale = i18n.code() === "en" ? "en-GB" : i18n.code();
  $("file-list").replaceChildren(
    ...draft.files.map((f) => {
      const li = document.createElement("li");
      li.className = "file-item";
      const head = document.createElement("div");
      head.className = "file-head";
      const name = document.createElement("span");
      name.className = "file-name notranslate";
      name.translate = false;
      name.append(icon(fileIcon(f.type)), f.name);
      const size = document.createElement("span");
      size.className = "file-size";
      size.textContent = files.formatSize(f.data.length, locale);
      const remove = button("file-remove", i18n.t("files.remove"));
      remove.setAttribute("aria-label", i18n.t("files.remove_label", { name: f.name }));
      remove.addEventListener("click", () => {
        wipe(f.data);
        draft.files = draft.files.filter((x) => x !== f);
        renderDraftFiles();
        $("file-choose").focus();
      });
      head.append(name, size, remove);
      const note = document.createElement("p");
      note.className = "small muted";
      note.textContent = i18n.t(noteKey(f.kind));
      li.append(head, note);
      return li;
    }),
  );
  const used = draft.files.reduce((n, f) => n + f.data.length, 0);
  $("files-total").textContent = draft.files.length
    ? i18n.t("files.total", { size: files.formatSize(used, locale) })
    : "";
}

async function onFilesChosen(list: FileList | null): Promise<void> {
  if (!list || !list.length) return;
  setError("files-error", "");
  const errors: string[] = [];
  for (const file of Array.from(list)) {
    preparing++;
    $("files-status").textContent = i18n.t("files.preparing", { name: file.name });
    try {
      const f = await files.prepare(file);
      if (files.totalChunks([...draft.files, f]) > files.MAX_CHUNKS) {
        wipe(f.data);
        throw new files.FileRefused("too_many");
      }
      draft.files.push(f);
      renderDraftFiles();
    } catch (e) {
      const reason = e instanceof files.FileRefused ? e.reason : e instanceof UpdatedError ? "updated" : "broken";
      errors.push(i18n.t(`files.refused_${reason}`, { name: file.name }));
    } finally {
      preparing--;
    }
  }
  $("files-status").textContent = "";
  setError("files-error", errors.join(" "));
}

async function onCopy(): Promise<void> {
  if (!session) return;
  try {
    await navigator.clipboard.writeText(session.message.text);
    $("copy-status").textContent = i18n.t("read.copied");
  } catch {
    $("copy-status").textContent = i18n.t("read.copy_failed");
  }
}

// ---------------------------------------------------------------- replying

async function enterReply(): Promise<void> {
  if (!session) return show("home");
  const intoNew = !!session.message.next_sentence;
  $("reply-lead").textContent = i18n.t(intoNew ? "reply.lead_new" : "reply.lead_same");
  fillTtl($<HTMLSelectElement>("reply-ttl"), DEFAULT_TTL);
  updateCount("reply-text", "reply-count");
  show("reply");
  if (!$<HTMLTextAreaElement>("reply-next").value) await suggest("reply");
}

async function onReplySend(): Promise<void> {
  if (busy || !session) return;
  const button = $<HTMLButtonElement>("reply-send");
  const text = $<HTMLTextAreaElement>("reply-text").value;
  setError("reply-error", "");
  if (!text.trim()) return setError("reply-error", i18n.t("write.empty"));
  if (chars(text) > MAX_TEXT_CHARS) {
    return setError("reply-error", i18n.t("write.too_long", { over: chars(text) - MAX_TEXT_CHARS }));
  }
  const wantsNew = $<HTMLInputElement>("reply-new").checked;
  const nextField = $<HTMLTextAreaElement>("reply-next");
  let nextSentence = "";
  if (wantsNew) {
    const verdict = await assess(nextField, "reply");
    renderMeter("reply-", verdict);
    if (!verdict.ok) {
      setError("reply-error", $("reply-meter-text").lastChild?.textContent ?? "");
      nextField.focus();
      return;
    }
    nextSentence = nextField.value.trim();
  }
  const ttl = Number($<HTMLSelectElement>("reply-ttl").value);
  // The reply goes under the new sentence the contact set, if any; otherwise under the same sentence.
  const target = session.message.next_sentence ?? session.sentence;
  setBusy(button, true, "reply.send", "reply.working");
  let keys: SlotKeys | undefined;
  try {
    // The slot must be empty before a reply can go into it.
    await burnNow();
    keys = target === session.sentence ? session.keys : await keysFromSentence(target);
    const res = await seal(keys, { v: 1, text, next_sentence: nextSentence || undefined }, ttl);
    if (!res.ok) {
      setError("reply-error", errorText(res.error));
      return;
    }
    const expires = Date.now() + ttl * 1000;
    forgetEverything();
    showSent({ expires, reply: true, nextSentence });
  } catch (e) {
    setError("reply-error", errorText(e instanceof KdfError ? e.kind : "failed"));
  } finally {
    if (keys && keys !== session?.keys) wipeKeys(keys);
    setBusy(button, false, "reply.send", "reply.working");
  }
}

// ------------------------------------------------------------------ write

function updateCount(fieldId: string, countId: string): void {
  const n = chars($<HTMLTextAreaElement>(fieldId).value);
  const fmt = new Intl.NumberFormat(i18n.code() === "en" ? "en-GB" : i18n.code());
  $(countId).textContent = i18n.t("write.count", { used: fmt.format(n), max: fmt.format(MAX_TEXT_CHARS) });
}

async function onWriteNext(): Promise<void> {
  const text = $<HTMLTextAreaElement>("msg").value;
  setError("write-error", "");
  if (!text.trim()) return setError("write-error", i18n.t("write.empty"));
  if (chars(text) > MAX_TEXT_CHARS) {
    return setError("write-error", i18n.t("write.too_long", { over: chars(text) - MAX_TEXT_CHARS }));
  }
  if (preparing > 0) return;
  draft.text = text;
  draft.ttl = Number($<HTMLSelectElement>("ttl").value);
  show("sentence");
  if (!$<HTMLTextAreaElement>("sentence").value) await suggest("post");
}

// ------------------------------------------------------------- navigation

function go(target: string): void {
  switch (target) {
    case "write":
      fillTtl($<HTMLSelectElement>("ttl"), draft.ttl);
      updateCount("msg", "msg-count");
      return show("write");
    case "decoy":
      void enterDecoy();
      return;
    case "reply":
      void enterReply();
      return;
    case "read":
      return showRead();
    case "home":
      if (currentScreen === "sent" || currentScreen === "nothing") forgetEverything();
      return show("home");
    default:
      return show(target as Screen);
  }
}

// ---------------------------------------------------------- safety hooks

function installSafety(): void {
  $("leave").addEventListener("click", leaveNow);
  let lastEscape = Number.NEGATIVE_INFINITY;
  document.addEventListener("keydown", (e) => {
    if (e.key !== "Escape") return;
    const now = performance.now();
    if (now - lastEscape < 1000) leaveNow();
    lastEscape = now;
  });
  // Hide everything when the user switches app or tab (BRIEF 10).
  const cover = $("cover");
  document.addEventListener("visibilitychange", () => {
    const hidden = document.visibilityState === "hidden";
    cover.hidden = !hidden;
    document.body.classList.toggle("covered", hidden);
  });
  // Belt and braces: the page never stores anything, and it should not be restored from the back-forward cache.
  // Leaving or reloading the page clears memory but does not destroy the server copy, so the
  // message can be reopened within the 10-minute lock if the page was lost by mistake.
  window.addEventListener("pagehide", () => forgetEverything({ keepServerCopy: true }));
}

function fillLanguages(): void {
  const select = $<HTMLSelectElement>("lang");
  const codes = Object.keys(i18n.LIVE);
  $("lang-row").hidden = codes.length < 2;
  select.replaceChildren(
    ...codes.map((c) => {
      const o = document.createElement("option");
      o.value = c;
      o.textContent = i18n.languageName(c);
      o.lang = c;
      o.selected = c === i18n.code();
      return o;
    }),
  );
  $("translate-body").textContent = i18n.t("safety.translate_body", {
    languages: codes.map((c) => i18n.languageName(c)).join(", "),
  });
  const onion = $("onion");
  if (__ONION__) onion.textContent = __ONION__;
  else onion.textContent = i18n.t("safety.limits_1_pending");
}

async function init(): Promise<void> {
  await i18n.load(i18n.detect());
  i18n.apply();
  fillLanguages();
  installSafety();

  document.addEventListener("click", (e) => {
    const el = (e.target as HTMLElement).closest<HTMLElement>("[data-go], [data-back]");
    if (!el || busy) return;
    if (el.dataset.go) go(el.dataset.go);
    else if (el.dataset.target) go(el.dataset.target);
  });
  $("lang").addEventListener("change", async (e) => {
    await i18n.load((e.target as HTMLSelectElement).value);
    i18n.apply();
    fillLanguages();
    show(currentScreen);
  });
  $("msg").addEventListener("input", () => updateCount("msg", "msg-count"));
  const fileInput = $<HTMLInputElement>("file-input");
  fileInput.accept = files.ACCEPT;
  $("file-choose").addEventListener("click", () => fileInput.click());
  fileInput.addEventListener("change", async () => {
    const chosen = fileInput.files;
    await onFilesChosen(chosen);
    fileInput.value = "";
  });
  $("reply-text").addEventListener("input", () => updateCount("reply-text", "reply-count"));
  $("write-next").addEventListener("click", () => void onWriteNext());
  $("suggest").addEventListener("click", () => void suggest("post"));
  $("reply-suggest").addEventListener("click", () => void suggest("reply"));
  $("send").addEventListener("click", () => void onSend());
  $("open").addEventListener("click", () => void onOpen());
  $("copy").addEventListener("click", () => void onCopy());
  $("forget").addEventListener("click", () => {
    forgetEverything();
    show("home");
  });
  $("reply-send").addEventListener("click", () => void onReplySend());
  $("reply-new").addEventListener("change", (e) => {
    const on = (e.target as HTMLInputElement).checked;
    $("reply-own").hidden = !on;
    if (!on) $("reply-new-group").hidden = true;
  });
  $("reply-own").addEventListener("click", () => {
    const group = $("reply-new-group");
    group.hidden = !group.hidden;
    $("reply-own").setAttribute("aria-expanded", String(!group.hidden));
  });
  $("sent-toggle").addEventListener("click", () => {
    const box = $("sent-sentences");
    const open = box.hidden;
    box.hidden = !open;
    $("sent-sentence").textContent = open ? lastSentSentence : "";
    $("sent-decoy-sentence").textContent = open ? lastDecoySentence : "";
    $("sent-decoy-box").hidden = !lastDecoySentence;
    $("sent-real-label").hidden = !lastDecoySentence;
    $("sent-toggle").textContent = i18n.t(open ? "sent.hide_sentence" : "sent.show_sentence");
    $("sent-toggle").setAttribute("aria-expanded", String(open));
  });
  const recheck = (which: Which) =>
    debounce(async () => {
      const field = $<HTMLTextAreaElement>(FIELD[which]);
      renderMeter(METER[which], null, true);
      renderMeter(METER[which], await assess(field, which));
    }, 300);
  $("sentence").addEventListener("input", recheck("post"));
  $("reply-next").addEventListener("input", recheck("reply"));
  $("decoy-sentence").addEventListener("input", recheck("decoy"));
  $("decoy-suggest").addEventListener("click", () => void suggest("decoy"));
  $("decoy-save").addEventListener("click", () => void onDecoySave());
  $("decoy-remove").addEventListener("click", () => {
    clearDecoy();
    $("decoy-link").focus();
  });

  show(wasmAvailable() ? "home" : "nowasm");
}

void init();
