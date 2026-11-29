// Every user-visible string comes from /client/i18n/<code>.json. Nothing is hard-coded.
import en from "../i18n/en.json";

export type Strings = Record<string, unknown> & { _meta: { language: string; dir: "ltr" | "rtl"; status: string } };

/** Languages offered in the selector, each named in its own language and script. Only reviewed languages are listed (BRIEF 10). */
export const LIVE: Record<string, { name: string; load: () => Promise<Strings> }> = {
  en: { name: "English", load: async () => en as Strings },
};

let current: Strings = en as Strings;
let currentCode = "en";

export function code(): string {
  return currentCode;
}

export function t(key: string, params: Record<string, string | number> = {}): string {
  const raw = current[key] ?? (en as Record<string, unknown>)[key];
  if (typeof raw !== "string") return key;
  return raw.replace(/\{(\w+)\}/g, (_m, p: string) => (p in params ? String(params[p]) : `{${p}}`));
}

/** Choose the first live language from navigator.languages, falling back to English. Held in memory only. */
export function detect(): string {
  for (const tag of navigator.languages ?? [navigator.language]) {
    const lower = tag.toLowerCase();
    if (lower in LIVE) return lower;
    const base = lower.split("-")[0]!;
    if (base in LIVE) return base;
  }
  return "en";
}

export async function load(c: string): Promise<void> {
  const entry = LIVE[c];
  if (!entry) return;
  current = await entry.load();
  currentCode = c;
}

export function languageName(c: string): string {
  return LIVE[c]?.name ?? c;
}

/** Fill every [data-i18n] element and set the document language and direction. */
export function apply(root: ParentNode = document): void {
  root.querySelectorAll<HTMLElement>("[data-i18n]").forEach((el) => {
    el.textContent = t(el.dataset.i18n!);
  });
  document.documentElement.lang = currentCode;
  document.documentElement.dir = current._meta.dir;
  document.title = t("app.title");
}
