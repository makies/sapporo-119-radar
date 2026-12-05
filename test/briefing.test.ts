import { describe, expect, it } from "vitest";
import { buildBriefing } from "../worker/briefing";
import type { AmbulanceStatus, IncidentCategory, IncidentWithDistance } from "../worker/types";

function incident(over: Partial<IncidentWithDistance> & { category?: IncidentCategory } = {}): IncidentWithDistance {
  return {
    id: "x", status: "active", day_label: "出動中", jurisdiction: "札幌市消防局", type: "救助出動",
    type_short: "救助", category: "rescue", color: "#f97316", icon: "🛟", priority: 2,
    address: "中央区北1条西2丁目", geocode_query: "q", time: "15:12", minutes_of_day: 912,
    lat: 43.07, lng: 141.35, matched_title: "a", approximate: false,
    distance_km: 1.2, direction: "北", in_radius: true,
    ...over,
  };
}
const ambulance: AmbulanceStatus[] = [{ jurisdiction: "札幌市消防局", today_count: 312, active_ambulances: 41 }];
const brief = (radius: number, active: IncidentWithDistance[], today: IncidentWithDistance[] = []) =>
  buildBriefing("2026年12月5日 15時30分現在", "自宅", radius, active, today, ambulance);

describe("buildBriefing", () => {
  it("出動がなければ safe", () => {
    const b = brief(3, []);
    expect(b.level).toBe("safe");
    expect(b.headline).toBe("現在、自宅周辺（半径3km以内）で出動中の災害はありません");
    expect(b.summary).toContain("札幌圏6消防本部すべてで、現在進行中の災害出動はありません。");
    expect(b.summary).toContain("救急車は現在 41 台が出動中（本日累計 312 件）");
  });

  it("範囲外でだけ出動していれば caution", () => {
    const b = brief(3, [incident({ in_radius: false, distance_km: 8.4, direction: "東" })]);
    expect(b.level).toBe("caution");
    expect(b.headline).toBe("周辺（半径3km以内）の現在出動はなし（札幌圏全体では 1 件出動中）");
    expect(b.summary).toContain("東 8.4km");
  });

  it("範囲内で出動していれば warning で、最寄りを案内する", () => {
    const b = brief(3, [
      incident({ address: "遠い方", distance_km: 2.5 }),
      incident({ address: "近い方", distance_km: 0.8, direction: "南西" }),
    ]);
    expect(b.level).toBe("warning");
    expect(b.headline).toBe("設定エリア（半径3km以内）で現在 2 件の災害出動中");
    expect(b.summary).toContain("「救助出動」（近い方・南西 0.8km）");
    expect(b.nearby_active_count).toBe(2);
  });

  it("範囲内に火災があれば danger", () => {
    const b = brief(3, [incident(), incident({ category: "fire", type: "火災出動" })]);
    expect(b.level).toBe("danger");
    expect(b.headline).toBe("【注意】設定エリア（半径3km以内）で火災出動が発生中");
  });

  it("半径 0 は「札幌圏全域」と表示する", () => {
    expect(brief(0, []).headline).toBe("現在、札幌圏全域で出動中の災害はありません");
    expect(brief(0, [incident({ category: "fire" })]).headline).toBe("【注意】札幌圏全域で火災出動が発生中");
    const today = [incident({ status: "today", time: "09:03", type: "火災出動" })];
    expect(brief(0, [], today).summary).toContain("本日の札幌圏の出動履歴は 1 件。");
    expect(brief(0, [], today).headline).not.toContain("50km");
  });

  it("本日の履歴が範囲外だけなら、最寄りを案内する", () => {
    const today = [
      incident({ status: "today", in_radius: false, distance_km: 9.1, address: "遠い" }),
      incident({ status: "today", in_radius: false, distance_km: 4.2, address: "近い", direction: "西" }),
    ];
    expect(brief(3, [], today).summary).toContain("本日の半径3km以内での出動はありません（最寄りは 近い・西 4.2km の救助出動）。");
  });
});
