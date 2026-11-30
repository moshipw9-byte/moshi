// Private weekly totals for the owner (DECISIONS.md D-056, D-057). Needs the access key.
import * as i18n from "./i18n.ts";

declare const __API_ORIGIN__: string;

interface Week {
  week: string;
  sent: number;
  collected: number;
  expired: number;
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
  const keyField = $("stats-key") as HTMLInputElement;
  const show = async () => {
    $("stats-error").textContent = "";
    $("stats-status").textContent = "";
    // The key goes only in a request header, never in the address; the field is emptied straight away.
    const key = keyField.value.trim();
    keyField.value = "";
    if (!key) return;
    try {
      const res = await fetch(__API_ORIGIN__ + "/v1/stats", {
        headers: { Authorization: `Bearer ${key}` },
        credentials: "omit",
        cache: "no-store",
        referrerPolicy: "no-referrer",
      });
      if (res.status === 404) {
        $("stats-error").textContent = i18n.t("stats.wrong_key");
        return;
      }
      if (!res.ok) throw new Error(String(res.status));
      const { weeks } = (await res.json()) as { weeks: Week[] };
      $("stats-panel").hidden = false;
      $("stats-table").hidden = weeks.length === 0;
      if (!weeks.length) $("stats-status").textContent = i18n.t("stats.empty");
      $("stats-body").replaceChildren(
        ...weeks.map((w) => {
          const tr = document.createElement("tr");
          const th = document.createElement("th");
          th.scope = "row";
          th.textContent = date.format(mondayOf(w.week));
          tr.append(th);
          for (const v of [w.sent, w.collected, w.expired]) {
            const td = document.createElement("td");
            td.textContent = num.format(v);
            tr.append(td);
          }
          return tr;
        }),
      );
    } catch {
      $("stats-error").textContent = i18n.t("stats.error");
    }
  };
  $("stats-show").addEventListener("click", () => void show());
  keyField.addEventListener("keydown", (e) => {
    if (e.key === "Enter") void show();
  });
  // Hide the numbers when the page is hidden, like the message screen.
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") {
      $("stats-body").replaceChildren();
      $("stats-panel").hidden = true;
    }
  });
}

void main();
