// Loaded only when a typed English sentence of six or more words is checked (DECISIONS.md D-022, D-024).
//
// Two estimates; the lower one counts:
//  1. zxcvbn on the words joined without spaces. zxcvbn scores each space as a random
//     character, which inflates sentences by 20 bits or more, so the spaces are removed.
//  2. A word-level estimate, because an attacker guesses whole words: each word costs
//     log2(its rank in the English frequency list); an unlisted word costs as much as the
//     rarest listed word, plus one bit; a word already used costs log2(words so far) + 1.
//
// Dictionaries are chosen for sentences, not passwords: English common words, first names,
// word sequences and the diceware list. Surnames, Wikipedia titles and leaked passwords are
// left out to cut the download from about 820 KB to about 270 KB compressed.
import { ZxcvbnFactory } from "@zxcvbn-ts/core";
import adjacencyGraphs from "@zxcvbn-ts/language-common/dist/adjacencyGraphs.json.mjs";
import diceware from "@zxcvbn-ts/language-common/dist/diceware.json.mjs";
import commonWords from "@zxcvbn-ts/language-en/dist/commonWords.json.mjs";
import firstnames from "@zxcvbn-ts/language-en/dist/firstnames.json.mjs";
import wordSequences from "@zxcvbn-ts/language-en/dist/wordSequences.json.mjs";

const zxcvbn = new ZxcvbnFactory({
  // Same keys as the packages' own index files; word sequences spread into separate lists.
  dictionary: {
    "diceware-common": diceware,
    "commonWords-en": commonWords,
    "firstnames-en": firstnames,
    ...wordSequences,
  },
  graphs: adjacencyGraphs,
});

const rank = new Map<string, number>();
(commonWords as string[]).forEach((w, i) => {
  if (!rank.has(w)) rank.set(w, i + 1);
});
const UNLISTED_BITS = Math.log2(rank.size) + 1;

/** Words as the attacker's dictionary sees them: lower case, letters and digits only. */
function words(sentence: string): string[] {
  return sentence
    .split(" ")
    .map((w) => w.replace(/[^\p{L}\p{N}]/gu, ""))
    .filter(Boolean);
}

export function wordModelLog10(sentence: string): number {
  let bits = 0;
  const seen: string[] = [];
  for (const w of words(sentence)) {
    if (seen.includes(w)) bits += Math.log2(seen.length) + 1;
    else bits += Math.min(Math.log2(rank.get(w) ?? Infinity), UNLISTED_BITS);
    seen.push(w);
  }
  return bits * Math.log10(2);
}

/** Expects an already normalised sentence (lower case, single spaces). */
export function log10Guesses(sentence: string): number {
  const joined = words(sentence).join("");
  return Math.min(zxcvbn.check(joined).guessesLog10, wordModelLog10(sentence));
}
