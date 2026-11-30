// Sentence generation and strength checks (BRIEF 7.6).
// The word list and the strength estimator are loaded only when a sentence screen opens.
import { normaliseSentence } from "../../crypto/index.ts";
// Loaded with the page, not on demand, so that a deployment while the page is open cannot
// remove them from under it (DECISIONS.md D-058).
import wordlistEn from "./wordlist-en.ts";
import blocklistEn from "./blocklist-en.ts";

/** A part of the page could not be loaded, almost always because Moshi was updated while it was open. */
export class UpdatedError extends Error {}

/** Load an on-demand part of the page; a failure becomes UpdatedError. */
export async function loadChunk<T>(load: () => Promise<T>): Promise<T> {
  try {
    return await load();
  } catch {
    throw new UpdatedError("updated");
  }
}

export const GENERATED_WORDS = 7;
export const MIN_TYPED_WORDS = 6;
/** 2^60 guesses, as log10. */
export const MIN_LOG10_GUESSES = 60 * Math.log10(2);
/** Below 2^45 the meter shows Weak; between 2^45 and 2^60, Fair (and still refused). */
const FAIR_LOG10_GUESSES = 45 * Math.log10(2);

let words: string[] | undefined;

async function wordlist(): Promise<string[]> {
  if (!words) {
    words = wordlistEn;
    if (words.length !== 7776) throw new Error("word list must have 7,776 words");
  }
  return words;
}

/** Uniform random integer in [0, n) with rejection sampling: no modulo bias. */
export function randomBelow(n: number): number {
  const limit = Math.floor(0x100000000 / n) * n;
  const buf = new Uint32Array(1);
  for (;;) {
    crypto.getRandomValues(buf);
    if (buf[0]! < limit) return buf[0]! % n;
  }
}

/** Seven words from the EFF large list, about 90 bits. */
export async function generateSentence(): Promise<string> {
  const list = await wordlist();
  const out: string[] = [];
  for (let i = 0; i < GENERATED_WORDS; i++) out.push(list[randomBelow(list.length)]!);
  return out.join(" ");
}

/** Words as the checks see them: normalised, punctuation removed. */
export function tokens(sentence: string): string[] {
  return normaliseSentence(sentence)
    .split(" ")
    .map((w) => w.replace(/[^\p{L}\p{N}]/gu, ""))
    .filter(Boolean);
}

// ------------------------------------------------------------- block list

let blocked: string[][] | undefined;

async function blocklist(): Promise<string[][]> {
  if (!blocked) {
    blocked = blocklistEn
      .split("\n")
      .filter((l) => l && !l.startsWith("#"))
      .map((l) => tokens(l))
      .filter((t) => t.length >= 3);
  }
  return blocked;
}

/** Longest run of consecutive words shared by a and b. */
function longestSharedRun(a: string[], b: string[]): number {
  let best = 0;
  let prev = new Array<number>(b.length + 1).fill(0);
  for (let i = 1; i <= a.length; i++) {
    const cur = new Array<number>(b.length + 1).fill(0);
    for (let j = 1; j <= b.length; j++) {
      if (a[i - 1] === b[j - 1]) {
        cur[j] = prev[j - 1]! + 1;
        if (cur[j]! > best) best = cur[j]!;
      }
    }
    prev = cur;
  }
  return best;
}

/**
 * A sentence is a known phrase if it shares a run of consecutive words with a listed phrase
 * that is at least 4 words long, or covers the whole listed phrase.
 */
export async function isKnownPhrase(sentence: string): Promise<boolean> {
  const s = tokens(sentence);
  for (const phrase of await blocklist()) {
    const run = longestSharedRun(s, phrase);
    if (run >= Math.min(4, phrase.length)) return true;
  }
  return false;
}

// --------------------------------------------------------------- strength

export type Level = 0 | 1 | 2 | 3 | 4;
export type Verdict =
  | { ok: true; level: 4; reason: "generated" | "strong"; count: number }
  | { ok: false; level: Level; reason: "too_few_words" | "known_phrase" | "too_guessable" | "empty" | "unavailable" | "updated"; count: number };

let estimator: ((s: string) => number) | undefined;

async function log10Guesses(sentence: string): Promise<number> {
  if (!estimator) {
    const mod = await loadChunk(() => import("./zxcvbn-en.ts"));
    estimator = mod.log10Guesses;
  }
  return estimator(sentence);
}

/**
 * Check a sentence. A generated sentence is accepted as it is.
 * A typed sentence needs 6 or more words, must not be a known phrase, and in English
 * must reach 2^60 estimated guesses.
 */
export async function check(sentence: string, opts: { generated: boolean; english: boolean }): Promise<Verdict> {
  try {
    return await checkInner(sentence, opts);
  } catch (e) {
    // Fail closed: if the checks cannot run (a lost connection, or a deployment while the page
    // was open), the sentence is not accepted.
    return { ok: false, level: 0, reason: e instanceof UpdatedError ? "updated" : "unavailable", count: tokens(sentence).length };
  }
}

async function checkInner(sentence: string, opts: { generated: boolean; english: boolean }): Promise<Verdict> {
  const count = tokens(sentence).length;
  if (count === 0) return { ok: false, level: 0, reason: "empty", count };
  if (opts.generated) return { ok: true, level: 4, reason: "generated", count };
  if (count < MIN_TYPED_WORDS) return { ok: false, level: 1, reason: "too_few_words", count };
  if (await isKnownPhrase(sentence)) return { ok: false, level: 1, reason: "known_phrase", count };
  if (opts.english) {
    const g = await log10Guesses(normaliseSentence(sentence));
    if (g < FAIR_LOG10_GUESSES) return { ok: false, level: 2, reason: "too_guessable", count };
    if (g < MIN_LOG10_GUESSES) return { ok: false, level: 3, reason: "too_guessable", count };
  }
  return { ok: true, level: 4, reason: "strong", count };
}

// ------------------------------------------------- checking a typed sentence (DECISIONS.md D-062)

let effSet: Set<string> | undefined;
function eff(): Set<string> {
  effSet ??= new Set(wordlistEn);
  return effSet;
}

function distance(a: string, b: string, max: number): number {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    let rowMin = i;
    for (let j = 1; j <= b.length; j++) {
      cur[j] = Math.min(prev[j]! + 1, cur[j - 1]! + 1, prev[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1));
      rowMin = Math.min(rowMin, cur[j]!);
    }
    if (rowMin > max) return max + 1;
    prev = cur;
  }
  return prev[b.length]!;
}

/** The closest word in Moshi's word list, at most two letters away. */
export function closestWord(w: string): string | undefined {
  let best: string | undefined;
  let bestD = 3;
  for (const cand of wordlistEn) {
    const d = distance(w, cand, 2);
    if (d < bestD) {
      bestD = d;
      best = cand;
      if (d === 1) break;
    }
  }
  return best;
}

export interface TypedCheck {
  /** The sentence with stray punctuation removed, when every word is one of Moshi's words. */
  cleaned?: string;
  /** Words that look like mistakes in a Moshi-suggested sentence. */
  suspects: { word: string; suggestion?: string }[];
  /** Set when the sentence looks like a suggested one but does not have seven words. */
  count?: number;
}

/**
 * Suggested sentences are seven words from the EFF list. Keyboards add full stops, curl
 * apostrophes and "correct" rare words. When the typed words look like a suggested sentence,
 * clean or question them before any attempt is made. Nothing leaves the phone.
 */
export function checkTyped(input: string): TypedCheck {
  const list = eff();
  const words = normaliseSentence(input)
    .split(" ")
    .map((w) => w.replace(/[^\p{L}\p{N}-]/gu, "").replace(/^-+|-+$/g, ""))
    .filter(Boolean);
  const known = words.filter((w) => list.has(w)).length;
  if (words.length === GENERATED_WORDS && known === GENERATED_WORDS) return { cleaned: words.join(" "), suspects: [] };
  // Not a suggested sentence at all (the person chose their own): leave it alone.
  if (known < 4 || known < words.length - 2) return { suspects: [] };
  const suspects = words.filter((w) => !list.has(w)).map((word) => ({ word, suggestion: closestWord(word) }));
  return { suspects, count: words.length !== GENERATED_WORDS ? words.length : undefined };
}
