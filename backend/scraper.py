from __future__ import annotations

import re
import time
from dataclasses import dataclass, asdict
from typing import Any

import httpx
from bs4 import BeautifulSoup

SAPPORO_119_URL = "https://www.119.city.sapporo.jp/saigai/sghp.html"

SAPPORO_WARDS = (
    "中央区",
    "北区",
    "東区",
    "白石区",
    "豊平区",
    "南区",
    "西区",
    "厚別区",
    "手稲区",
    "清田区",
)

INCIDENT_CATEGORY_META: dict[str, dict[str, str]] = {
    "火災": {"key": "fire", "color": "#ef4444", "icon": "🔥", "priority": "1"},
    "車両火災": {"key": "fire", "color": "#ef4444", "icon": "🔥", "priority": "1"},
    "林野火災": {"key": "fire", "color": "#ef4444", "icon": "🔥", "priority": "1"},
    "救助": {"key": "rescue", "color": "#f97316", "icon": "🛟", "priority": "2"},
    "水難救助": {"key": "rescue", "color": "#f97316", "icon": "🛟", "priority": "2"},
    "警戒": {"key": "alert", "color": "#eab308", "icon": "⚠️", "priority": "3"},
    "救急隊支援": {"key": "ambulance_support", "color": "#3b82f6", "icon": "🚑", "priority": "4"},
    "その他": {"key": "other", "color": "#8b5cf6", "icon": "🚨", "priority": "5"},
}


def classify_incident(raw_type: str) -> dict[str, str]:
    cleaned = raw_type.replace("出動", "").strip()
    for label, meta in INCIDENT_CATEGORY_META.items():
        if label in cleaned:
            return {"label": raw_type.strip(), "short": cleaned, **meta}
    return {
        "label": raw_type.strip(),
        "short": cleaned or "出動",
        "key": "other",
        "color": "#8b5cf6",
        "icon": "🚨",
        "priority": "5",
    }


def normalize_address(jurisdiction: str, raw_address: str) -> tuple[str, str]:
    """Return (display_address, geocode_query)."""
    display = re.sub(r"\s+", " ", raw_address).strip()
    q = re.sub(r"\s*付近$", "", display).strip()
    if any(q.startswith(w) for w in SAPPORO_WARDS):
        return display, f"北海道札幌市{q}"
    if q.startswith("北海道"):
        return display, q
    if any(q.startswith(city) for city in ("札幌市", "江別市", "千歳市", "恵庭市", "北広島市", "石狩市", "当別町", "新篠津村")):
        return display, f"北海道{q}"
    if "札幌" in jurisdiction:
        return display, f"北海道札幌市{q}"
    return display, f"北海道{q}"


def _parse_block_items(
    text: str,
    jurisdiction: str,
    status: str,
    day_label: str,
) -> list[dict[str, Any]]:
    items: list[dict[str, Any]] = []
    current_type = "災害出動"
    for raw_line in text.splitlines():
        line = raw_line.replace("\u3000", " ").strip()
        if not line:
            continue
        if "現在出動中の災害はありません" in line or line == "出動なし":
            continue
        if line.startswith("●"):
            current_type = line.lstrip("●").strip()
            continue
        if line.startswith("・"):
            body = line.lstrip("・").strip()
            m = re.match(r"^(.+?)（(\d{1,2})時(\d{1,2})分）$", body)
            if m:
                raw_addr = m.group(1).strip()
                hour, minute = int(m.group(2)), int(m.group(3))
                time_str = f"{hour:02d}:{minute:02d}"
                minutes_of_day = hour * 60 + minute
            else:
                raw_addr = body
                time_str = ""
                minutes_of_day = -1

            display_addr, geo_query = normalize_address(jurisdiction, raw_addr)
            meta = classify_incident(current_type)
            items.append(
                {
                    "id": f"{status}:{jurisdiction}:{meta['short']}:{display_addr}:{time_str}",
                    "status": status,  # active | today | yesterday
                    "day_label": day_label,
                    "jurisdiction": jurisdiction,
                    "type": meta["label"],
                    "type_short": meta["short"],
                    "category": meta["key"],
                    "color": meta["color"],
                    "icon": meta["icon"],
                    "priority": int(meta["priority"]),
                    "address": display_addr,
                    "geocode_query": geo_query,
                    "time": time_str,
                    "minutes_of_day": minutes_of_day,
                }
            )
    return items


def parse_sapporo_119_html(html: str) -> dict[str, Any]:
    soup = BeautifulSoup(html, "html.parser")

    # Normalize <br> tags to newlines for clean text extraction
    for br in soup.find_all("br"):
        br.replace_with("\n")

    full_text = soup.get_text("\n")

    # Updated timestamp
    m_updated = re.search(
        r"(\d{4}年\d{1,2}月\d{1,2}日[\s\u3000]+\d{1,2}時\d{1,2}分現在)",
        full_text,
    )
    updated_at = (
        re.sub(r"[\s\u3000]+", " ", m_updated.group(1)).strip()
        if m_updated
        else "取得時刻不明"
    )

    # Extract h2 sections
    h2s = soup.find_all("h2")
    sections: dict[str, list[Any]] = {}
    for h2 in h2s:
        title = re.sub(r"[\s\u3000]+", " ", h2.get_text()).strip()
        nodes: list[Any] = []
        sib = h2.next_sibling
        while sib is not None:
            if getattr(sib, "name", None) == "h2":
                break
            nodes.append(sib)
            sib = sib.next_sibling
        sections[title] = nodes

    def nodes_to_text(nodes: list[Any]) -> str:
        parts: list[str] = []
        for n in nodes:
            if hasattr(n, "get_text"):
                parts.append(n.get_text("\n"))
            else:
                parts.append(str(n))
        return "\n".join(parts)

    # 1. 現在の災害出動
    active_items: list[dict[str, Any]] = []
    active_key = next((k for k in sections if "現在の災害出動" in k), None)
    if active_key:
        sec_text = nodes_to_text(sections[active_key])
        parts = re.split(r"〇([^\n]+)", sec_text)
        # parts: [preamble, jurisdiction1, body1, jurisdiction2, body2, ...]
        for i in range(1, len(parts), 2):
            jur = parts[i].strip()
            body = parts[i + 1] if i + 1 < len(parts) else ""
            active_items.extend(_parse_block_items(body, jur, "active", "出動中"))

    # 2. 現在の救急出動
    ambulance: list[dict[str, Any]] = []
    amb_key = next((k for k in sections if "現在の救急出動" in k), None)
    if amb_key:
        sec_text = nodes_to_text(sections[amb_key])
        parts = re.split(r"〇([^\n]+)", sec_text)
        for i in range(1, len(parts), 2):
            jur = parts[i].strip()
            body = parts[i + 1] if i + 1 < len(parts) else ""
            m_today = re.search(r"本日の救急出動件数[\s\u3000]*(\d+)件", body)
            m_active = re.search(r"現在出動中の救急車[\s\u3000]*(\d+)台", body)
            ambulance.append(
                {
                    "jurisdiction": jur,
                    "today_count": int(m_today.group(1)) if m_today else 0,
                    "active_ambulances": int(m_active.group(1)) if m_active else 0,
                }
            )

    # 3. 過去の災害出動 (table with 2 columns: 本日 / 昨日)
    today_items: list[dict[str, Any]] = []
    yesterday_items: list[dict[str, Any]] = []
    today_label = "本日"
    yesterday_label = "昨日"

    past_key = next((k for k in sections if "過去の災害出動" in k), None)
    if past_key:
        table = next(
            (n for n in sections[past_key] if getattr(n, "name", None) == "table"),
            None,
        )
        if table:
            rows = table.find_all("tr")
            current_jur = "札幌市"
            for row in rows:
                tds = row.find_all("td")
                if not tds:
                    continue
                row_text = re.sub(r"[\s\u3000]+", " ", row.get_text()).strip()
                if len(tds) == 2 and "本日" in tds[0].get_text() and "昨日" in tds[1].get_text():
                    today_label = re.sub(r"[\s\u3000]+", "", tds[0].get_text()).strip()
                    yesterday_label = re.sub(r"[\s\u3000]+", "", tds[1].get_text()).strip()
                    continue
                if len(tds) == 1 and "〇" in row_text:
                    current_jur = row_text.lstrip("〇").strip()
                    continue
                if len(tds) == 2:
                    today_items.extend(
                        _parse_block_items(tds[0].get_text("\n"), current_jur, "today", today_label)
                    )
                    yesterday_items.extend(
                        _parse_block_items(tds[1].get_text("\n"), current_jur, "yesterday", yesterday_label)
                    )

    # 4. 統計
    stats: dict[str, Any] = {"calls_119": {}, "sapporo": {}}
    stats_key = next((k for k in sections if "統 計" in k or "統計" in k), None)
    if stats_key:
        tables = [n for n in sections[stats_key] if getattr(n, "name", None) == "table"]
        if len(tables) >= 1:
            rows = tables[0].find_all("tr")
            if len(rows) >= 2:
                cols = [c.get_text(strip=True) for c in rows[1].find_all("td")]
                if len(cols) >= 5:
                    stats["calls_119"] = {
                        "today": cols[1],
                        "month": cols[2],
                        "year": cols[3],
                        "yoy": cols[4],
                    }
        if len(tables) >= 2:
            for row in tables[1].find_all("tr")[1:]:
                cols = [c.get_text(strip=True) for c in row.find_all("td")]
                if len(cols) >= 5:
                    stats["sapporo"][cols[0]] = {
                        "yesterday": cols[1],
                        "month": cols[2],
                        "year": cols[3],
                        "yoy": cols[4],
                    }

    # Sort each bucket newest-first
    active_items.sort(key=lambda x: (-x["minutes_of_day"], x["priority"]))
    today_items.sort(key=lambda x: (-x["minutes_of_day"], x["priority"]))
    yesterday_items.sort(key=lambda x: (-x["minutes_of_day"], x["priority"]))

    return {
        "source_url": SAPPORO_119_URL,
        "updated_at": updated_at,
        "fetched_at": int(time.time()),
        "today_label": today_label,
        "yesterday_label": yesterday_label,
        "active": active_items,
        "today": today_items,
        "yesterday": yesterday_items,
        "ambulance": ambulance,
        "stats": stats,
    }


_CACHE: dict[str, Any] = {"ts": 0.0, "data": None}
CACHE_TTL_SECONDS = 60


async def fetch_sapporo_119(force_refresh: bool = False) -> dict[str, Any]:
    now = time.time()
    if not force_refresh and _CACHE["data"] is not None and (now - _CACHE["ts"]) < CACHE_TTL_SECONDS:
        return _CACHE["data"]

    async with httpx.AsyncClient(
        timeout=15.0,
        follow_redirects=True,
        headers={"User-Agent": "Sapporo119Radar/0.1 (+hackathon-demo)"},
    ) as client:
        resp = await client.get(SAPPORO_119_URL)
        resp.raise_for_status()
        resp.encoding = "utf-8"
        data = parse_sapporo_119_html(resp.text)

    _CACHE["ts"] = now
    _CACHE["data"] = data
    return data
