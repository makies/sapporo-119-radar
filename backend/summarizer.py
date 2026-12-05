from __future__ import annotations

from typing import Any


def build_situation_briefing(
    updated_at: str,
    home_label: str,
    radius_km: float,
    active: list[dict[str, Any]],
    today: list[dict[str, Any]],
    ambulance: list[dict[str, Any]],
) -> dict[str, Any]:
    """Generate a clear, immediate Japanese situation briefing for the user's area."""
    nearby_active = [x for x in active if x.get("in_radius")]
    nearby_today = [x for x in today if x.get("in_radius")]

    sapporo_amb = next((a for a in ambulance if "札幌" in a["jurisdiction"]), None)

    # Determine alert level
    if any(x["category"] == "fire" for x in nearby_active):
        level = "danger"
        headline = f"【注意】設定エリア（半径{radius_km:g}km以内）で火災出動が発生中"
    elif nearby_active:
        level = "warning"
        headline = f"設定エリア（半径{radius_km:g}km以内）で現在 {len(nearby_active)} 件の災害出動中"
    elif active:
        level = "caution"
        headline = f"周辺（半径{radius_km:g}km以内）の現在出動はなし（札幌圏全体では {len(active)} 件出動中）"
    else:
        level = "safe"
        headline = f"現在、{home_label}周辺（半径{radius_km:g}km以内）で出動中の災害はありません"

    lines: list[str] = []

    if nearby_active:
        top = sorted(nearby_active, key=lambda x: x.get("distance_km") or 999)[0]
        dist_txt = f"{top['direction']} {top['distance_km']:.1f}km" if top.get("distance_km") is not None else ""
        lines.append(
            f"最寄りの出動中事案は {top['time']} 発生の「{top['type']}」（{top['address']}・{dist_txt}）です。"
        )
    elif active:
        top = sorted(active, key=lambda x: x.get("distance_km") or 999)[0]
        dist_txt = f"{top['direction']} {top['distance_km']:.1f}km" if top.get("distance_km") is not None else ""
        lines.append(
            f"札幌圏全体では {top['jurisdiction']}（{top['address']}・{dist_txt}）で「{top['type']}」が出動中です。"
        )
    else:
        lines.append("札幌圏6消防本部すべてで、現在進行中の災害出動はありません。")

    # Recent siren explanation ("今サイレン聞こえたんだけど？")
    if nearby_today:
        recent = nearby_today[0]
        dist_txt = f"{recent['direction']} {recent['distance_km']:.1f}km" if recent.get("distance_km") is not None else ""
        lines.append(
            f"本日の周辺履歴は {len(nearby_today)} 件。直近は {recent['time']} の「{recent['type']}」（{recent['address']}・{dist_txt}）でした。"
        )
    elif today:
        nearest_today = sorted(
            [x for x in today if x.get("distance_km") is not None],
            key=lambda x: x["distance_km"],
        )
        if nearest_today:
            n = nearest_today[0]
            lines.append(
                f"本日の半径{radius_km:g}km以内での出動はありません（最寄りは {n['address']}・{n['direction']} {n['distance_km']:.1f}km の{n['type']}）。"
            )

    if sapporo_amb:
        lines.append(
            f"札幌市内の救急車は現在 {sapporo_amb['active_ambulances']} 台が出動中（本日累計 {sapporo_amb['today_count']} 件）。サイレンが聞こえた場合、救急出動の可能性もあります。"
        )

    return {
        "level": level,  # safe | caution | warning | danger
        "headline": headline,
        "summary": " ".join(lines),
        "nearby_active_count": len(nearby_active),
        "nearby_today_count": len(nearby_today),
        "updated_at": updated_at,
    }
