import type { GeocodedIncident, GeocodeEntry, GsiAddressResult, Incident, IncidentWithDistance } from "./types";

export const GSI_SEARCH_URL = "https://msearch.gsi.go.jp/address-search/AddressSearch";

export const FALLBACK_COORDS: Record<string, [number, number]> = {
  "中央区": [43.0554, 141.3410],
  "北区": [43.0908, 141.3408],
  "東区": [43.0760, 141.3638],
  "白石区": [43.0476, 141.4050],
  "豊平区": [43.0312, 141.3802],
  "南区": [42.9899, 141.3534],
  "西区": [43.0744, 141.3008],
  "厚別区": [43.0378, 141.4721],
  "手稲区": [43.1219, 141.2449],
  "清田区": [42.9963, 141.4428],
  "江別市": [43.1039, 141.5363],
  "千歳市": [42.8209, 141.6509],
  "恵庭市": [42.8832, 141.5795],
  "北広島市": [42.9857, 141.5633],
  "石狩市": [43.1725, 141.3183],
  "当別町": [43.2255, 141.5150],
  "札幌市": [43.0621, 141.3544],
};

// Per-isolate in-memory cache
const geocodeMemCache = new Map<string, GeocodeEntry>();

/** テスト用: isolate 内のメモリキャッシュを捨てる */
export function resetGeocodeCacheForTesting(): void {
  geocodeMemCache.clear();
}

export async function geocodeOne(query: string): Promise<GeocodeEntry | null> {
  const memo = geocodeMemCache.get(query);
  if (memo) return memo;

  const cache = caches.default;
  const cacheReq = new Request(
    `https://cache.internal/gsi-geocode/v1?q=${encodeURIComponent(query)}`
  );
  const cached = await cache.match(cacheReq);
  if (cached) {
    const entry = await cached.json<GeocodeEntry>();
    geocodeMemCache.set(query, entry);
    return entry;
  }

  try {
    const resp = await fetch(`${GSI_SEARCH_URL}?q=${encodeURIComponent(query)}`);
    if (resp.ok) {
      const results = await resp.json<GsiAddressResult[]>();
      const first = Array.isArray(results) ? results[0] : undefined;
      const coords = first?.geometry?.coordinates;
      if (first && Array.isArray(coords) && coords.length >= 2) {
        const entry: GeocodeEntry = {
          lat: Number(coords[1]),
          lng: Number(coords[0]),
          matched_title: first.properties?.title || query,
          approximate: false,
        };
        geocodeMemCache.set(query, entry);
        await cache.put(
          cacheReq,
          new Response(JSON.stringify(entry), {
            headers: {
              "Content-Type": "application/json",
              "Cache-Control": "public, max-age=604800",
            },
          })
        );
        return entry;
      }
    }
  } catch (_) {}

  for (const [key, [lat, lng]] of Object.entries(FALLBACK_COORDS)) {
    if (query.includes(key)) {
      const entry: GeocodeEntry = { lat, lng, matched_title: `${key}（代表地点）`, approximate: true };
      geocodeMemCache.set(query, entry);
      return entry;
    }
  }
  return null;
}

export async function geocodeIncidents(incidents: Incident[]): Promise<GeocodedIncident[]> {
  // Prioritize active -> today -> yesterday and cap live GSI calls per request
  // to stay well within Cloudflare Workers Free plan's 50-subrequest limit.
  const MAX_LIVE_GSI_CALLS = 25;
  const seen = new Set<string>();
  const missing: string[] = [];
  for (const item of incidents) {
    const q = item.geocode_query;
    if (!q || seen.has(q) || geocodeMemCache.has(q)) continue;
    seen.add(q);
    missing.push(q);
  }

  const toFetch = missing.slice(0, MAX_LIVE_GSI_CALLS);
  const chunkSize = 6;
  for (let i = 0; i < toFetch.length; i += chunkSize) {
    await Promise.all(toFetch.slice(i, i + chunkSize).map((q) => geocodeOne(q)));
  }

  return incidents.map((item): GeocodedIncident => {
    const geo = geocodeMemCache.get(item.geocode_query);
    if (geo) {
      return { ...item, lat: geo.lat, lng: geo.lng, matched_title: geo.matched_title, approximate: geo.approximate };
    }
    for (const [key, [lat, lng]] of Object.entries(FALLBACK_COORDS)) {
      if (item.geocode_query && item.geocode_query.includes(key)) {
        return { ...item, lat, lng, matched_title: `${key}（代表地点）`, approximate: true };
      }
    }
    return { ...item, lat: null, lng: null, matched_title: null, approximate: true };
  });
}

export function haversineKm(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const toRad = (d: number) => (d * Math.PI) / 180;
  const R = 6371.0;
  const dp = toRad(lat2 - lat1);
  const dl = toRad(lng2 - lng1);
  const a =
    Math.sin(dp / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dl / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(a));
}

export function cardinalDirection(lat1: number, lng1: number, lat2: number, lng2: number): string {
  const dy = lat2 - lat1;
  const dx = (lng2 - lng1) * Math.cos((lat1 * Math.PI) / 180);
  const angle = ((Math.atan2(dx, dy) * 180) / Math.PI + 360) % 360;
  const dirs = ["北", "北東", "東", "南東", "南", "南西", "西", "北西"];
  return dirs[Math.floor((angle + 22.5) / 45) % 8] ?? "北";
}

export function attachDistance(
  items: GeocodedIncident[],
  homeLat: number,
  homeLng: number,
  radiusKm: number
): IncidentWithDistance[] {
  return items.map((item): IncidentWithDistance => {
    if (typeof item.lat === "number" && typeof item.lng === "number") {
      const dist = haversineKm(homeLat, homeLng, item.lat, item.lng);
      return {
        ...item,
        distance_km: Math.round(dist * 100) / 100,
        direction: cardinalDirection(homeLat, homeLng, item.lat, item.lng),
        in_radius: radiusKm <= 0 || dist <= radiusKm,
      };
    }
    return { ...item, distance_km: null, direction: null, in_radius: false };
  });
}

// 国土地理院 AddressSearch を呼ぶ。上流エラーやタイムアウトは例外にする
// （「住所が見つからない」と「検索できなかった」を区別するため）
export async function searchGsiAddress(query: string): Promise<GsiAddressResult[]> {
  const resp = await fetch(`${GSI_SEARCH_URL}?q=${encodeURIComponent(query)}`, {
    signal: AbortSignal.timeout(8000),
  });
  if (!resp.ok) throw new Error(`GSI AddressSearch HTTP ${resp.status}`);
  const results = await resp.json<unknown>();
  return Array.isArray(results) ? (results as GsiAddressResult[]) : [];
}
