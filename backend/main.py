from __future__ import annotations

from pathlib import Path
from typing import Any

from fastapi import FastAPI, Query
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles

from backend.geocoder import (
    cardinal_direction,
    geocode_free_text,
    geocode_incidents,
    haversine_km,
)
from backend.scraper import fetch_sapporo_119
from backend.summarizer import build_situation_briefing

BASE_DIR = Path(__file__).resolve().parent.parent
STATIC_DIR = BASE_DIR / "static"

# Default home: Sapporo Station / Central Sapporo
DEFAULT_LAT = 43.0687
DEFAULT_LNG = 141.3508

app = FastAPI(title="サイレンレーダー札幌", version="0.1.0")
app.mount("/static", StaticFiles(directory=str(STATIC_DIR)), name="static")


def _attach_distance(
    items: list[dict[str, Any]],
    home_lat: float,
    home_lng: float,
    radius_km: float,
) -> list[dict[str, Any]]:
    out: list[dict[str, Any]] = []
    for item in items:
        copy = dict(item)
        if copy.get("lat") is not None and copy.get("lng") is not None:
            dist = haversine_km(home_lat, home_lng, copy["lat"], copy["lng"])
            copy["distance_km"] = round(dist, 2)
            copy["direction"] = cardinal_direction(home_lat, home_lng, copy["lat"], copy["lng"])
            copy["in_radius"] = radius_km <= 0 or dist <= radius_km
        else:
            copy["distance_km"] = None
            copy["direction"] = None
            copy["in_radius"] = False
        out.append(copy)
    return out


@app.get("/")
async def index() -> FileResponse:
    return FileResponse(STATIC_DIR / "index.html")


@app.get("/mobile")
async def mobile_simulator() -> FileResponse:
    return FileResponse(STATIC_DIR / "mobile.html")


@app.get("/api/health")
async def health() -> dict[str, str]:
    return {"status": "ok"}


@app.get("/api/geocode")
async def api_geocode(q: str = Query(..., min_length=1)) -> dict[str, Any]:
    results = await geocode_free_text(q)
    return {"query": q, "results": results}


@app.get("/api/dispatches")
async def api_dispatches(
    lat: float = Query(DEFAULT_LAT),
    lng: float = Query(DEFAULT_LNG),
    radius_km: float = Query(3.0, ge=0.0, le=100.0),
    home_label: str = Query("設定地点"),
    refresh: bool = Query(False),
) -> dict[str, Any]:
    raw = await fetch_sapporo_119(force_refresh=refresh)

    all_items = raw["active"] + raw["today"] + raw["yesterday"]
    geocoded = await geocode_incidents(all_items)

    n_active = len(raw["active"])
    n_today = len(raw["today"])

    active = _attach_distance(geocoded[:n_active], lat, lng, radius_km)
    today = _attach_distance(geocoded[n_active : n_active + n_today], lat, lng, radius_km)
    yesterday = _attach_distance(geocoded[n_active + n_today :], lat, lng, radius_km)

    briefing = build_situation_briefing(
        updated_at=raw["updated_at"],
        home_label=home_label,
        radius_km=radius_km if radius_km > 0 else 50.0,
        active=active,
        today=today,
        ambulance=raw["ambulance"],
    )

    return {
        "source_url": raw["source_url"],
        "updated_at": raw["updated_at"],
        "fetched_at": raw["fetched_at"],
        "today_label": raw["today_label"],
        "yesterday_label": raw["yesterday_label"],
        "home": {"lat": lat, "lng": lng, "radius_km": radius_km, "label": home_label},
        "briefing": briefing,
        "active": active,
        "today": today,
        "yesterday": yesterday,
        "ambulance": raw["ambulance"],
        "stats": raw["stats"],
    }
