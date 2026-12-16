// @vitest-environment node
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { isMarketClosed } from "../../server/bot-checks.mjs";
import { defaultCalendarsDir, loadMarketCalendars } from "../../server/bot-runtime.mjs";

const DATA_DIR = fileURLToPath(new URL("../../server/data/", import.meta.url));
const FILE = join(DATA_DIR, "cn-a-market-closures.json");

// Verbatim from 上证公告〔2025〕45号「关于上海证券交易所2026年部分节假日休市安排的通知」(2025-12-22),
// https://www.sse.com.cn/disclosure/announcement/general/c/c_20251222_10802507.shtml
const NOTICE_2026 = [
  "（一）元旦：1月1日（星期四）至1月3日（星期六）休市，1月5日（星期一）起照常开市。另外，1月4日（星期日）为周末休市。",
  "（二）春节：2月15日（星期日）至2月23日（星期一）休市，2月24日（星期二）起照常开市。另外，2月14日（星期六）、2月28日（星期六）为周末休市。",
  "（三）清明节：4月4日（星期六）至4月6日（星期一）休市，4月7日（星期二）起照常开市。",
  "（四）劳动节：5月1日（星期五）至5月5日（星期二）休市，5月6日（星期三）起照常开市。另外，5月9日（星期六）为周末休市。",
  "（五）端午节：6月19日（星期五）至6月21日（星期日）休市，6月22日（星期一）起照常开市。",
  "（六）中秋节：9月25日（星期五）至9月27日（星期日）休市，9月28日（星期一）起照常开市。",
  "（七）国庆节：10月1日（星期四）至10月7日（星期三）休市，10月8日（星期四）起照常开市。另外，9月20日（星期日）、10月10日（星期六）为周末休市。",
];

const WEEKDAY = "日一二三四五六";
const pad = (n: number) => String(n).padStart(2, "0");
const iso = (y: number, m: number, d: number) => `${y}-${pad(m)}-${pad(d)}`;
const weekdayOf = (y: number, m: number, d: number) => WEEKDAY[new Date(Date.UTC(y, m - 1, d)).getUTCDay()];
// 15:35 Shanghai on that date, the time a close-of-market automation fires.
const at = (date: string) => Date.parse(`${date}T07:35:00Z`);

const MENTION = /(\d{1,2})月(\d{1,2})日（星期([日一二三四五六])）/g;
const RANGE = /(\d{1,2})月(\d{1,2})日（星期[日一二三四五六]）至(\d{1,2})月(\d{1,2})日（星期[日一二三四五六]）休市/;

function expandNotice(year: number, lines: string[]) {
  const dates: string[] = [];
  for (const line of lines) {
    const m = line.match(RANGE);
    if (!m) throw new Error(`no closure range in: ${line}`);
    const cur = new Date(Date.UTC(year, Number(m[1]) - 1, Number(m[2])));
    const end = new Date(Date.UTC(year, Number(m[3]) - 1, Number(m[4])));
    while (cur <= end) {
      dates.push(iso(cur.getUTCFullYear(), cur.getUTCMonth() + 1, cur.getUTCDate()));
      cur.setUTCDate(cur.getUTCDate() + 1);
    }
  }
  return dates;
}

describe("cn-a market closures data", () => {
  const cal = JSON.parse(readFileSync(FILE, "utf8"));

  it("has the calendar shape with an official source per year", () => {
    expect(cal).toMatchObject({ market: "cn-a", timeZone: "Asia/Shanghai" });
    for (const [year, y] of Object.entries<any>(cal.years)) {
      expect(year).toMatch(/^\d{4}$/);
      expect(y.source.url).toMatch(/^https:\/\/www\.sse\.com\.cn\//);
      expect(y.source.title).toBeTruthy();
      expect(y.source.recordedAt).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      for (const d of y.closures) expect(d.startsWith(`${year}-`)).toBe(true);
      expect(new Set(y.closures).size).toBe(y.closures.length);
      expect([...y.closures].sort()).toEqual(y.closures);
    }
  });

  it("only records years the exchange has published (2026 now; 2027 not yet)", () => {
    expect(Object.keys(cal.years)).toEqual(["2026"]);
  });

  it("every weekday the notice states matches the real calendar", () => {
    for (const line of NOTICE_2026) {
      for (const m of line.matchAll(MENTION)) {
        expect(`${m[1]}月${m[2]}日 星期${weekdayOf(2026, Number(m[1]), Number(m[2]))}`).toBe(`${m[1]}月${m[2]}日 星期${m[3]}`);
      }
    }
  });

  it("2026 closures equal exactly the ranges in the notice text", () => {
    expect(cal.years["2026"].closures).toEqual(expandNotice(2026, NOTICE_2026));
    expect(cal.years["2026"].source.title).toContain("上证公告〔2025〕45号");
  });

  it("classifies boundary days as the notice says", () => {
    const c = loadMarketCalendars(DATA_DIR)["cn-a"];
    expect(c).toBeDefined();
    const status = (d: string) => isMarketClosed(at(d), c);
    // Last closed day and first open day of each holiday.
    expect(status("2026-01-02")).toMatchObject({ status: "closed", reason: "holiday" });
    expect(status("2026-01-05")).toMatchObject({ status: "open" });
    expect(status("2026-02-23")).toMatchObject({ status: "closed", reason: "holiday" });
    expect(status("2026-02-24")).toMatchObject({ status: "open" });
    expect(status("2026-04-06")).toMatchObject({ status: "closed", reason: "holiday" });
    expect(status("2026-04-07")).toMatchObject({ status: "open" });
    expect(status("2026-05-05")).toMatchObject({ status: "closed", reason: "holiday" });
    expect(status("2026-05-06")).toMatchObject({ status: "open" });
    expect(status("2026-06-19")).toMatchObject({ status: "closed", reason: "holiday" });
    expect(status("2026-06-22")).toMatchObject({ status: "open" });
    expect(status("2026-09-25")).toMatchObject({ status: "closed", reason: "holiday" });
    expect(status("2026-09-28")).toMatchObject({ status: "open" });
    expect(status("2026-10-07")).toMatchObject({ status: "closed", reason: "holiday" });
    expect(status("2026-10-08")).toMatchObject({ status: "open" });
    // Make-up working Saturdays/Sundays stay closed for the market ("为周末休市").
    for (const d of ["2026-01-04", "2026-02-14", "2026-02-28", "2026-05-09", "2026-09-20", "2026-10-10"]) {
      expect(status(d)).toMatchObject({ status: "closed", reason: "weekend" });
    }
    // An ordinary trading day, and an unpublished year that must fail closed.
    expect(status("2026-12-16")).toMatchObject({ status: "open" });
    expect(status("2027-01-04")).toMatchObject({ status: "unknown", reason: "calendar_missing" });
  });

  it("is what the runtime loads by default", () => {
    expect(loadMarketCalendars(defaultCalendarsDir())["cn-a"]?.years?.["2026"]).toBeDefined();
  });
});
