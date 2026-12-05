import type { AmbulanceStatus, Briefing, BriefingLevel, IncidentWithDistance } from "./types";

export function buildBriefing(
  updatedAt: string,
  homeLabel: string,
  radiusKm: number,
  active: IncidentWithDistance[],
  today: IncidentWithDistance[],
  ambulance: AmbulanceStatus[]
): Briefing {
  const nearbyActive = active.filter((x) => x.in_radius);
  const nearbyToday = today.filter((x) => x.in_radius);
  const sapporoAmb = ambulance.find((a) => a.jurisdiction.includes("札幌"));
  // radiusKm <= 0 は「全域」（全件が範囲内）
  const allArea = !(radiusKm > 0);
  const areaText = allArea ? "札幌圏全域" : `設定エリア（半径${radiusKm}km以内）`;

  let level: BriefingLevel = "safe";
  let headline = allArea
    ? "現在、札幌圏全域で出動中の災害はありません"
    : `現在、${homeLabel}周辺（半径${radiusKm}km以内）で出動中の災害はありません`;
  if (nearbyActive.some((x) => x.category === "fire")) {
    level = "danger";
    headline = `【注意】${areaText}で火災出動が発生中`;
  } else if (nearbyActive.length > 0) {
    level = "warning";
    headline = `${areaText}で現在 ${nearbyActive.length} 件の災害出動中`;
  } else if (active.length > 0) {
    // 全域では全件が範囲内なので、ここに来るのは半径指定のときだけ
    level = "caution";
    headline = `周辺（半径${radiusKm}km以内）の現在出動はなし（札幌圏全体では ${active.length} 件出動中）`;
  }

  // 距離が不明なものは最後に回す
  const byDistance = (a: IncidentWithDistance, b: IncidentWithDistance) =>
    (a.distance_km ?? 999) - (b.distance_km ?? 999);
  const distText = (x: IncidentWithDistance) =>
    x.distance_km != null ? `${x.direction} ${x.distance_km.toFixed(1)}km` : "";

  const lines: string[] = [];
  const nearestNearbyActive = [...nearbyActive].sort(byDistance)[0];
  const nearestActive = [...active].sort(byDistance)[0];
  if (nearestNearbyActive) {
    const top = nearestNearbyActive;
    lines.push(`最寄りの出動中事案は ${top.time} 発生の「${top.type}」（${top.address}・${distText(top)}）です。`);
  } else if (nearestActive) {
    const top = nearestActive;
    lines.push(`札幌圏全体では ${top.jurisdiction}（${top.address}・${distText(top)}）で「${top.type}」が出動中です。`);
  } else {
    lines.push("札幌圏6消防本部すべてで、現在進行中の災害出動はありません。");
  }

  const recent = nearbyToday[0];
  if (recent) {
    lines.push(
      `本日の${allArea ? "札幌圏の出動履歴" : "周辺履歴"}は ${nearbyToday.length} 件。直近は ${recent.time} の「${recent.type}」（${recent.address}・${distText(recent)}）でした。`
    );
  } else if (today.length > 0) {
    // 全域では nearbyToday === today なので、ここに来るのは半径指定のときだけ
    const nearest = [...today].filter((x) => x.distance_km != null).sort(byDistance)[0];
    if (nearest) {
      lines.push(
        `本日の半径${radiusKm}km以内での出動はありません（最寄りは ${nearest.address}・${distText(nearest)} の${nearest.type}）。`
      );
    }
  }

  if (sapporoAmb) {
    lines.push(
      `札幌市内の救急車は現在 ${sapporoAmb.active_ambulances} 台が出動中（本日累計 ${sapporoAmb.today_count} 件）。サイレンが聞こえた場合、救急出動の可能性もあります。`
    );
  }

  return {
    level,
    headline,
    summary: lines.join(" "),
    nearby_active_count: nearbyActive.length,
    nearby_today_count: nearbyToday.length,
    updated_at: updatedAt,
  };
}
