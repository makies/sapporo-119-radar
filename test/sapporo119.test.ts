import { describe, expect, it } from "vitest";
import { classifyIncident, normalizeAddress, parseSapporo119Html } from "../worker/sapporo119";
import { fixtureHtml } from "./helpers";

describe("classifyIncident", () => {
  it.each([
    ["火災出動", "fire", 1],
    ["車両火災出動", "fire", 1],
    ["救助出動", "rescue", 2],
    ["警戒出動", "alert", 3],
    ["救急隊支援出動", "ambulance_support", 4],
    ["その他出動", "other", 5],
  ])("%s → %s", (raw, key, priority) => {
    const meta = classifyIncident(raw);
    expect(meta.key).toBe(key);
    expect(meta.priority).toBe(priority);
    expect(meta.label).toBe(raw);
  });

  it("「出動」だけのときは short を「出動」にする", () => {
    expect(classifyIncident("出動").short).toBe("出動");
  });
});

describe("normalizeAddress", () => {
  it.each([
    ["札幌市消防局", "中央区北1条西2丁目付近", "中央区北1条西2丁目付近", "北海道札幌市中央区北1条西2丁目"],
    ["江別市消防本部", "江別市野幌町", "江別市野幌町", "北海道江別市野幌町"],
    ["札幌市消防局", "北海道札幌市北区北8条西5丁目", "北海道札幌市北区北8条西5丁目", "北海道札幌市北区北8条西5丁目"],
    ["札幌市消防局", "真駒内公園", "真駒内公園", "北海道札幌市真駒内公園"],
    ["石狩北部地区消防事務組合", "厚田区厚田", "厚田区厚田", "北海道厚田区厚田"],
    ["札幌市消防局", "中央区  南3条西4丁目", "中央区 南3条西4丁目", "北海道札幌市中央区 南3条西4丁目"],
  ])("%s / %s", (jur, raw, display, query) => {
    expect(normalizeAddress(jur, raw)).toEqual([display, query]);
  });
});

describe("parseSapporo119Html", () => {
  const data = parseSapporo119Html(fixtureHtml);

  it("更新時刻を取り出す", () => {
    expect(data.updated_at).toBe("2026年12月5日 15時30分現在");
  });

  it("現在の災害出動を消防本部ごとに取り出し、新しい順に並べる", () => {
    expect(data.active.map((x) => [x.jurisdiction, x.type, x.address, x.time])).toEqual([
      ["札幌市消防局", "火災出動", "中央区北1条西2丁目付近", "15:12"],
      ["江別市消防本部", "警戒出動", "江別市野幌町", "15:01"],
      ["札幌市消防局", "救助出動", "豊平区福住2条1丁目", "14:50"],
    ]);
  });

  it("出動中の1件のフィールド", () => {
    expect(data.active[0]).toMatchObject({
      status: "active",
      day_label: "出動中",
      category: "fire",
      icon: "🔥",
      priority: 1,
      geocode_query: "北海道札幌市中央区北1条西2丁目",
      minutes_of_day: 15 * 60 + 12,
      id: "active:札幌市消防局:火災:中央区北1条西2丁目付近:15:12",
    });
  });

  it("「現在出動中の災害はありません」は件数に含めない", () => {
    expect(data.active.some((x) => x.jurisdiction === "千歳市消防本部")).toBe(false);
  });

  it("救急出動の件数と台数", () => {
    expect(data.ambulance).toEqual([
      { jurisdiction: "札幌市消防局", today_count: 312, active_ambulances: 41 },
      { jurisdiction: "江別市消防本部", today_count: 18, active_ambulances: 3 },
    ]);
  });

  it("過去の災害出動（本日・昨日）を表から取り出す", () => {
    expect(data.today_label).toBe("本日（12月5日）");
    expect(data.yesterday_label).toBe("昨日（12月4日）");
    expect(data.today.map((x) => [x.jurisdiction, x.type, x.time])).toEqual([
      ["札幌市消防局", "その他出動", "11:20"],
      ["札幌市消防局", "火災出動", "09:03"],
    ]);
    expect(data.yesterday.map((x) => [x.jurisdiction, x.type, x.time])).toEqual([
      ["札幌市消防局", "救急隊支援出動", "22:10"],
      ["恵庭市消防本部", "救助出動", "13:45"],
      ["札幌市消防局", "火災出動", "08:05"],
    ]);
  });

  it("想定外の HTML でも例外にせず空の結果を返す", () => {
    const empty = parseSapporo119Html("<html><body>メンテナンス中</body></html>");
    expect(empty.updated_at).toBe("取得時刻不明");
    expect(empty.active).toEqual([]);
    expect(empty.today).toEqual([]);
    expect(empty.ambulance).toEqual([]);
  });
});
