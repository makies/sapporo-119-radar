from __future__ import annotations

import asyncio
import json
import math
from pathlib import Path
from typing import Any

import httpx

GSI_SEARCH_URL = "https://msearch.gsi.go.jp/address-search/AddressSearch"
CACHE_PATH = Path(__file__).resolve().parent.parent / "data" / "geocode_cache.json"

# Fallback centroids for wards/cities in case exact street lookup misses
FALLBACK_COORDS: dict[str, tuple[float, float]] = {
    "中央区": (43.0554, 141.3410),
    "北区": (43.0908, 141.3408),
    "東区": (43.0760, 141.3638),
    "白石区": (43.0476, 141.4050),
    "豊平区": (43.0312, 141.3802),
    "南区": (42.9899, 141.3534),
    "西区": (43.0744, 141.3008),
    "厚別区": (43.0378, 141.4721),
    "手稲区": (43.1219, 141.2449),
    "清田区": (42.9963, 141.4428),
    "江別市": (43.1039, 141.5363),
    "千歳市": (42.8209, 141.6509),
    "恵庭市": (42.8832, 141.5795),
    "北広島市": (42.9857, 141.5633),
    "石狩市": (43.1725, 141.3183),
    "当別町": (43.2255, 141.5150),
    "札幌市": (43.0621, 141.3544),
}


def _load_cache() -> dict[str, dict[str, Any]]:
    if CACHE_PATH.exists():
        try:
            return json.loads(CACHE_PATH.read_text(encoding="utf-8"))
        except Exception:
            return {}
    return {}


def _save_cache(cache: dict[str, dict[str, Any]]) -> None:
    CACHE_PATH.parent.mkdir(parents=True, exist_ok=True)
    CACHE_PATH.write_text(
        json.dumps(cache, ensure_ascii=False, indent=2),
        encoding="utf-8",
    )


_MEM_CACHE: dict[str, dict[str, Any]] = _load_cache()


async def geocode_one(
    query: str,
    client: httpx.AsyncClient,
    sem: asyncio.Semaphore,
) -> dict[str, Any] | None:
    if query in _MEM_CACHE:
        return _MEM_CACHE[query]

    async with sem:
        try:
            resp = await client.get(GSI_SEARCH_URL, params={"q": query})
            resp.raise_for_status()
            results = resp.json()
            if isinstance(results, list) and results:
                coords = results[0]["geometry"]["coordinates"]
                entry = {
                    "lat": float(coords[1]),
                    "lng": float(coords[0]),
                    "matched_title": results[0].get("properties", {}).get("title", query),
                    "approximate": False,
                }
                _MEM_CACHE[query] = entry
                return entry
        except Exception:
            pass

    # Fallback: match ward/city centroid so marker still renders cleanly
    for key, (lat, lng) in FALLBACK_COORDS.items():
        if key in query:
            entry = {
                "lat": lat,
                "lng": lng,
                "matched_title": f"{key}（代表地点）",
                "approximate": True,
            }
            _MEM_CACHE[query] = entry
            return entry

    return None


async def geocode_incidents(incidents: list[dict[str, Any]]) -> list[dict[str, Any]]:
    unique_queries = sorted({item["geocode_query"] for item in incidents if item.get("geocode_query")})
    missing = [q for q in unique_queries if q not in _MEM_CACHE]

    if missing:
        sem = asyncio.Semaphore(8)
        async with httpx.AsyncClient(timeout=10.0) as client:
            await asyncio.gather(*(geocode_one(q, client, sem) for q in missing))
        _save_cache(_MEM_CACHE)

    enriched: list[dict[str, Any]] = []
    for item in incidents:
        geo = _MEM_CACHE.get(item["geocode_query"])
        copy = dict(item)
        if geo:
            copy["lat"] = geo["lat"]
            copy["lng"] = geo["lng"]
            copy["matched_title"] = geo["matched_title"]
            copy["approximate"] = geo["approximate"]
        else:
            copy["lat"] = None
            copy["lng"] = None
            copy["matched_title"] = None
            copy["approximate"] = True
        enriched.append(copy)
    return enriched


async def geocode_free_text(query: str) -> list[dict[str, Any]]:
    q = query.strip()
    if not q:
        return []
    search_q = q if ("北海道" in q or "札幌" in q) else f"北海道札幌市{q}"
    async with httpx.AsyncClient(timeout=10.0) as client:
        resp = await client.get(GSI_SEARCH_URL, params={"q": search_q})
        resp.raise_for_status()
        results = resp.json()
        if not results and search_q != q:
            resp = await client.get(GSI_SEARCH_URL, params={"q": q})
            resp.raise_for_status()
            results = resp.json()

    out: list[dict[str, Any]] = []
    if isinstance(results, list):
        for r in results[:5]:
            coords = r.get("geometry", {}).get("coordinates", [])
            if len(coords) >= 2:
                out.append(
                    {
                        "title": r.get("properties", {}).get("title", q),
                        "lat": float(coords[1]),
                        "lng": float(coords[0]),
                    }
                )
    return out


def haversine_km(lat1: float, lng1: float, lat2: float, lng2: float) -> float:
    r = 6371.0
    p1, p2 = math.radians(lat1), math.radians(lat2)
    dp = math.radians(lat2 - lat1)
    dl = math.radians(lng2 - lng1)
    a = math.sin(dp / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2
    return 2 * r * math.asin(math.sqrt(a))


def cardinal_direction(lat1: float, lng1: float, lat2: float, lng2: float) -> str:
    """Direction from (lat1, lng1) to (lat2, lng2) in Japanese 8-wind compass."""
    dy = lat2 - lat1
    dx = (lng2 - lng1) * math.cos(math.radians(lat1))
    angle = (math.degrees(math.atan2(dx, dy)) + 360) % 360
    dirs = ["北", "北東", "東", "南東", "南", "南西", "西", "北西"]
    idx = int((angle + 22.5) // 45) % 8
    return dirs[idx]
