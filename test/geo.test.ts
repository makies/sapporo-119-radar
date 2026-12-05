import { describe, expect, it } from "vitest";
import { attachDistance, cardinalDirection, haversineKm } from "../worker/geo";
import type { GeocodedIncident } from "../worker/types";

// 札幌駅
const HOME = { lat: 43.0687, lng: 141.3508 };

describe("haversineKm", () => {
  it("同じ地点は 0km", () => {
    expect(haversineKm(HOME.lat, HOME.lng, HOME.lat, HOME.lng)).toBe(0);
  });

  it("緯度 0.1 度はおよそ 11.1km", () => {
    expect(haversineKm(43.0, 141.35, 43.1, 141.35)).toBeCloseTo(11.12, 1);
  });

  it("札幌駅 → 新千歳空港はおよそ 41km", () => {
    expect(haversineKm(HOME.lat, HOME.lng, 42.7752, 141.6923)).toBeGreaterThan(38);
    expect(haversineKm(HOME.lat, HOME.lng, 42.7752, 141.6923)).toBeLessThan(44);
  });
});

describe("cardinalDirection", () => {
  const d = 0.01;
  it.each([
    ["北", d, 0],
    ["北東", d, d],
    ["東", 0, d],
    ["南東", -d, d],
    ["南", -d, 0],
    ["南西", -d, -d],
    ["西", 0, -d],
    ["北西", d, -d],
  ])("%s", (expected, dLat, dLng) => {
    // 経度方向は cos(緯度) で縮むので、斜め方向は経度を補正する
    const lngScale = 1 / Math.cos((HOME.lat * Math.PI) / 180);
    expect(cardinalDirection(HOME.lat, HOME.lng, HOME.lat + dLat, HOME.lng + dLng * lngScale)).toBe(expected);
  });
});

describe("attachDistance", () => {
  const base = {
    id: "x", status: "active", day_label: "出動中", jurisdiction: "札幌市消防局", type: "火災出動",
    type_short: "火災", category: "fire", color: "#ef4444", icon: "🔥", priority: 1,
    address: "a", geocode_query: "q", time: "12:00", minutes_of_day: 720, matched_title: "a", approximate: false,
  } as const;
  const near: GeocodedIncident = { ...base, lat: HOME.lat + 0.01, lng: HOME.lng };
  const far: GeocodedIncident = { ...base, lat: HOME.lat + 0.1, lng: HOME.lng };
  const unknown: GeocodedIncident = { ...base, lat: null, lng: null, matched_title: null, approximate: true };

  it("距離・方角・半径内判定を付ける", () => {
    const [a, b, c] = attachDistance([near, far, unknown], HOME.lat, HOME.lng, 3);
    expect(a).toMatchObject({ distance_km: 1.11, direction: "北", in_radius: true });
    expect(b).toMatchObject({ distance_km: 11.12, direction: "北", in_radius: false });
    expect(c).toMatchObject({ distance_km: null, direction: null, in_radius: false });
  });

  it("半径 0（全域）では座標があるものはすべて範囲内", () => {
    const res = attachDistance([near, far, unknown], HOME.lat, HOME.lng, 0);
    expect(res.map((x) => x.in_radius)).toEqual([true, true, false]);
  });
});
