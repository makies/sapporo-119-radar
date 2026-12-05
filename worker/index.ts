import { buildBriefing } from "./briefing";
import { attachDistance, geocodeIncidents, searchGsiAddress } from "./geo";
import { fetchSapporo119 } from "./sapporo119";

const DEFAULT_LAT = 43.0687;
const DEFAULT_LNG = 141.3508;

function jsonResponse(obj: unknown, status = 200): Response {
  return new Response(JSON.stringify(obj), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
    },
  });
}

export default {
  async fetch(request, env): Promise<Response> {
    const url = new URL(request.url);
    const path = url.pathname;

    if (path === "/api/health") {
      return jsonResponse({ status: "ok", runtime: "cloudflare-workers" });
    }

    if (path === "/api/geocode") {
      const q = (url.searchParams.get("q") || "").trim();
      if (!q) return jsonResponse({ query: q, results: [] });
      const searchQ = q.includes("北海道") || q.includes("札幌") ? q : `北海道札幌市${q}`;
      try {
        let results = await searchGsiAddress(searchQ);
        if (results.length === 0 && searchQ !== q) {
          results = await searchGsiAddress(q);
        }
        const out = results
          .map((r) => {
            const coords = r?.geometry?.coordinates;
            if (!Array.isArray(coords) || coords.length < 2) return null;
            const lat = Number(coords[1]);
            const lng = Number(coords[0]);
            if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
            return { title: r?.properties?.title || q, lat, lng };
          })
          .filter(Boolean)
          .slice(0, 5);
        return jsonResponse({ query: q, results: out });
      } catch (err) {
        // 詳細はクライアントに返さず Workers Logs にだけ出す
        console.error("geocode failed", { query: q, error: String(err) });
        return jsonResponse(
          { query: q, results: [], error: "住所検索サービスに接続できませんでした" },
          502
        );
      }
    }

    if (path === "/api/dispatches") {
      try {
        const lat = Number(url.searchParams.get("lat") || DEFAULT_LAT);
        const lng = Number(url.searchParams.get("lng") || DEFAULT_LNG);
        const radiusParam = Number(url.searchParams.get("radius_km") ?? 3.0);
        const radiusKm = Number.isFinite(radiusParam) ? radiusParam : 3.0;
        const homeLabel = url.searchParams.get("home_label") || "設定地点";
        const refresh = url.searchParams.get("refresh") === "true";

        const raw = await fetchSapporo119(refresh);
        const allItems = [...raw.active, ...raw.today, ...raw.yesterday];
        const geocoded = await geocodeIncidents(allItems);

        const nActive = raw.active.length;
        const nToday = raw.today.length;

        const active = attachDistance(geocoded.slice(0, nActive), lat, lng, radiusKm);
        const today = attachDistance(geocoded.slice(nActive, nActive + nToday), lat, lng, radiusKm);
        const yesterday = attachDistance(geocoded.slice(nActive + nToday), lat, lng, radiusKm);

        const briefing = buildBriefing(
          raw.updated_at,
          homeLabel,
          radiusKm,
          active,
          today,
          raw.ambulance
        );

        return jsonResponse({
          source_url: raw.source_url,
          updated_at: raw.updated_at,
          fetched_at: raw.fetched_at,
          today_label: raw.today_label,
          yesterday_label: raw.yesterday_label,
          home: { lat, lng, radius_km: radiusKm, label: homeLabel },
          briefing,
          active,
          today,
          yesterday,
          ambulance: raw.ambulance,
          stats: raw.stats,
        });
      } catch (err) {
        return jsonResponse({ error: String(err) }, 502);
      }
    }

    // Serve static assets from ./static
    if (path === "/mobile") {
      const mobileUrl = new URL("/mobile.html", url.origin);
      return env.ASSETS.fetch(new Request(mobileUrl, request));
    }
    if (path.startsWith("/static/")) {
      const assetUrl = new URL(path.replace(/^\/static/, ""), url.origin);
      return env.ASSETS.fetch(new Request(assetUrl, request));
    }
    return env.ASSETS.fetch(request);
  },
} satisfies ExportedHandler<Env>;
