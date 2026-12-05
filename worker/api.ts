import { Hono, type Context } from "hono";
import { buildBriefing } from "./briefing";
import { attachDistance, geocodeIncidents, searchGsiAddress } from "./geo";
import { fetchSapporo119 } from "./sapporo119";

const DEFAULT_LAT = 43.0687;
const DEFAULT_LNG = 141.3508;

export const api = new Hono<{ Bindings: Env }>();

// API のレスポンスはブラウザ・CDN にキャッシュさせない
api.use("*", async (c, next) => {
  await next();
  c.header("Cache-Control", "no-store");
});

api.get("/health", (c) => c.json({ status: "ok", runtime: "cloudflare-workers" }));

// 住所や自宅の座標は URL に載せると Workers Logs の呼び出しログに残るため、
// フロントは POST の JSON ボディで送る。GET は古いクライアント向けに残している。

type Params = Record<string, unknown>;

/** JSON ボディを読む。オブジェクトでなければ null */
async function readJsonBody(c: Context<{ Bindings: Env }>): Promise<Params | null> {
  const body: unknown = await c.req.json().catch(() => null);
  return body !== null && typeof body === "object" && !Array.isArray(body) ? (body as Params) : null;
}

const invalidBody = (c: Context<{ Bindings: Env }>) => c.json({ error: "JSON オブジェクトを送ってください" }, 400);

async function geocode(c: Context<{ Bindings: Env }>, params: Params) {
  const q = String(params.q ?? "").trim();
  if (!q) return c.json({ query: q, results: [] });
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
      .filter((r) => r !== null)
      .slice(0, 5);
    return c.json({ query: q, results: out });
  } catch (err) {
    // 詳細はクライアントに返さず Workers Logs にだけ出す（住所はログに出さない）
    console.error("geocode failed", { error: String(err) });
    return c.json({ query: q, results: [], error: "住所検索サービスに接続できませんでした" }, 502);
  }
}

async function dispatches(c: Context<{ Bindings: Env }>, params: Params) {
  try {
    const lat = Number(params.lat || DEFAULT_LAT);
    const lng = Number(params.lng || DEFAULT_LNG);
    const radiusParam = Number(params.radius_km ?? 3.0);
    const radiusKm = Number.isFinite(radiusParam) ? radiusParam : 3.0;
    const homeLabel = String(params.home_label || "設定地点");
    const refresh = params.refresh === true || params.refresh === "true";

    const raw = await fetchSapporo119(refresh);
    const allItems = [...raw.active, ...raw.today, ...raw.yesterday];
    const geocoded = await geocodeIncidents(allItems);

    const nActive = raw.active.length;
    const nToday = raw.today.length;

    const active = attachDistance(geocoded.slice(0, nActive), lat, lng, radiusKm);
    const today = attachDistance(geocoded.slice(nActive, nActive + nToday), lat, lng, radiusKm);
    const yesterday = attachDistance(geocoded.slice(nActive + nToday), lat, lng, radiusKm);

    const briefing = buildBriefing(raw.updated_at, homeLabel, radiusKm, active, today, raw.ambulance);

    return c.json({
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
    return c.json({ error: String(err) }, 502);
  }
}

api.get("/geocode", (c) => geocode(c, c.req.query()));
api.post("/geocode", async (c) => {
  const body = await readJsonBody(c);
  return body ? geocode(c, body) : invalidBody(c);
});

api.get("/dispatches", (c) => dispatches(c, c.req.query()));
api.post("/dispatches", async (c) => {
  const body = await readJsonBody(c);
  return body ? dispatches(c, body) : invalidBody(c);
});
