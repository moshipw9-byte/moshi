// Public weekly totals (DECISIONS.md D-056). Reads /v1/stats; shows rounded figures only.
import * as i18n from "./i18n.ts";

declare const __API_ORIGIN__: string;

interface Week {
  week: string;
  sent: number | null;
  collected: number | null;
  expired: number | null;
}

const $ = (id: string) => document.getElementById(id)!;

/** Monday of an ISO week, e.g. "2026-W49" -> 30 November 2026. */
function mondayOf(isoWeek: string): Date {
  const [y, w] = isoWeek.split("-W").map(Number) as [number, number];
  const jan4 = new Date(Date.UTC(y, 0, 4));
  const monday1 = new Date(jan4);
  monday1.setUTCDate(jan4.getUTCDate() - ((jan4.getUTCDay() + 6) % 7));
  monday1.setUTCDate(monday1.getUTCDate() + (w - 1) * 7);
  return monday1;
}

function cell(v: number | null, fmt: Intl.NumberFormat): string {
  return v === null ? i18n.t("stats.few") : fmt.format(v);
}

async function main(): Promise<void> {
  await i18n.load(i18n.detect());
  i18n.apply();
  const leave = () => location.replace("https://www.bbc.com/weather");
  $("leave").addEventListener("click", leave);
  let last = Number.NEGATIVE_INFINITY;
  document.addEventListener("keydown", (e) => {
    if (e.key !== "Escape") return;
    const now = performance.now();
    if (now - last < 1000) leave();
    last = now;
  });
  const locale = i18n.code() === "en" ? "en-GB" : i18n.code();
  const num = new Intl.NumberFormat(locale);
  const date = new Intl.DateTimeFormat(locale, { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });
  try {
    const res = await fetch(__API_ORIGIN__ + "/v1/stats", { credentials: "omit", cache: "no-store", referrerPolicy: "no-referrer" });
    if (!res.ok) throw new Error(String(res.status));
    const { weeks } = (await res.json()) as { weeks: Week[] };
    if (!weeks.length) {
      $("stats-status").textContent = i18n.t("stats.empty");
      return;
    }
    $("stats-body").replaceChildren(
      ...weeks.map((w) => {
        const tr = document.createElement("tr");
        const th = document.createElement("th");
        th.scope = "row";
        th.textContent = date.format(mondayOf(w.week));
        tr.append(th);
        for (const v of [w.sent, w.collected, w.expired]) {
          const td = document.createElement("td");
          td.textContent = cell(v, num);
          tr.append(td);
        }
        return tr;
      }),
    );
    $("stats-table").hidden = false;
  } catch {
    $("stats-status").textContent = i18n.t("stats.error");
  }
}

void main();
