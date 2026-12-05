const SAPPORO_119_URL = "https://www.119.city.sapporo.jp/saigai/sghp.html";
const GSI_SEARCH_URL = "https://msearch.gsi.go.jp/address-search/AddressSearch";

const DEFAULT_LAT = 43.0687;
const DEFAULT_LNG = 141.3508;

const SAPPORO_WARDS = [
  "中央区", "北区", "東区", "白石区", "豊平区",
  "南区", "西区", "厚別区", "手稲区", "清田区",
];

const INCIDENT_META: ReadonlyArray<Omit<IncidentMeta, "label" | "short"> & { match: string }> = [
  { match: "火災", key: "fire", color: "#ef4444", icon: "🔥", priority: 1 },
  { match: "救助", key: "rescue", color: "#f97316", icon: "🛟", priority: 2 },
  { match: "警戒", key: "alert", color: "#eab308", icon: "⚠️", priority: 3 },
  { match: "救急隊支援", key: "ambulance_support", color: "#3b82f6", icon: "🚑", priority: 4 },
];

const FALLBACK_COORDS: Record<string, [number, number]> = {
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

// ---- Types ----

type IncidentStatus = "active" | "today" | "yesterday";
type IncidentCategory = "fire" | "rescue" | "alert" | "ambulance_support" | "other";
type BriefingLevel = "safe" | "caution" | "warning" | "danger";

interface IncidentMeta {
  label: string;
  short: string;
  key: IncidentCategory;
  color: string;
  icon: string;
  priority: number;
}

/** 出動情報ページからパースした1件 */
interface Incident {
  id: string;
  status: IncidentStatus;
  day_label: string;
  jurisdiction: string;
  type: string;
  type_short: string;
  category: IncidentCategory;
  color: string;
  icon: string;
  priority: number;
  address: string;
  geocode_query: string;
  time: string;
  minutes_of_day: number;
}

interface GeocodeEntry {
  lat: number;
  lng: number;
  matched_title: string;
  approximate: boolean;
}

type GeocodedIncident = Incident & {
  lat: number | null;
  lng: number | null;
  matched_title: string | null;
  approximate: boolean;
};

type IncidentWithDistance = GeocodedIncident & {
  distance_km: number | null;
  direction: string | null;
  in_radius: boolean;
};

interface AmbulanceStatus {
  jurisdiction: string;
  today_count: number;
  active_ambulances: number;
}

interface ScrapeResult {
  source_url: string;
  updated_at: string;
  /** 上流から取得した時刻（UNIX 秒） */
  fetched_at: number;
  today_label: string;
  yesterday_label: string;
  active: Incident[];
  today: Incident[];
  yesterday: Incident[];
  ambulance: AmbulanceStatus[];
  stats: Record<string, unknown>;
}

interface Briefing {
  level: BriefingLevel;
  headline: string;
  summary: string;
  nearby_active_count: number;
  nearby_today_count: number;
  updated_at: string;
}

/** 国土地理院 AddressSearch のレスポンス要素（必要な部分のみ） */
interface GsiAddressResult {
  geometry?: { coordinates?: unknown[] };
  properties?: { title?: string };
}

// Per-isolate in-memory caches
let scrapeMemCache: { ts: number; data: ScrapeResult | null } = { ts: 0, data: null };
const geocodeMemCache = new Map<string, GeocodeEntry>();

function classifyIncident(rawType: string): IncidentMeta {
  const cleaned = rawType.replace(/出動/g, "").trim();
  for (const m of INCIDENT_META) {
    if (cleaned.includes(m.match)) {
      return {
        label: rawType.trim(),
        short: cleaned,
        key: m.key,
        color: m.color,
        icon: m.icon,
        priority: m.priority,
      };
    }
  }
  return {
    label: rawType.trim(),
    short: cleaned || "出動",
    key: "other",
    color: "#8b5cf6",
    icon: "🚨",
    priority: 5,
  };
}

function normalizeAddress(jurisdiction: string, rawAddress: string): [display: string, geocodeQuery: string] {
  const display = rawAddress.replace(/\s+/g, " ").trim();
  const q = display.replace(/\s*付近$/, "").trim();
  if (SAPPORO_WARDS.some((w) => q.startsWith(w))) {
    return [display, `北海道札幌市${q}`];
  }
  if (q.startsWith("北海道")) {
    return [display, q];
  }
  const cities = ["札幌市", "江別市", "千歳市", "恵庭市", "北広島市", "石狩市", "当別町", "新篠津村"];
  if (cities.some((c) => q.startsWith(c))) {
    return [display, `北海道${q}`];
  }
  if (jurisdiction.includes("札幌")) {
    return [display, `北海道札幌市${q}`];
  }
  return [display, `北海道${q}`];
}

function stripTags(html: string): string {
  return html
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(tr|p|div|h\d|li)>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">");
}

function parseBlockItems(
  text: string,
  jurisdiction: string,
  status: IncidentStatus,
  dayLabel: string
): Incident[] {
  const items: Incident[] = [];
  let currentType = "災害出動";
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.replace(/\u3000/g, " ").trim();
    if (!line) continue;
    if (line.includes("現在出動中の災害はありません") || line === "出動なし") continue;
    if (line.startsWith("●")) {
      currentType = line.replace(/^●+/, "").trim();
      continue;
    }
    if (line.startsWith("・")) {
      const body = line.replace(/^・+/, "").trim();
      const m = body.match(/^(.+?)（(\d{1,2})時(\d{1,2})分）$/);
      let rawAddr = body;
      let timeStr = "";
      let minutesOfDay = -1;
      if (m && m[1]) {
        rawAddr = m[1].trim();
        const hh = Number(m[2]);
        const mm = Number(m[3]);
        timeStr = `${String(hh).padStart(2, "0")}:${String(mm).padStart(2, "0")}`;
        minutesOfDay = hh * 60 + mm;
      }
      const [displayAddr, geoQuery] = normalizeAddress(jurisdiction, rawAddr);
      const meta = classifyIncident(currentType);
      items.push({
        id: `${status}:${jurisdiction}:${meta.short}:${displayAddr}:${timeStr}`,
        status,
        day_label: dayLabel,
        jurisdiction,
        type: meta.label,
        type_short: meta.short,
        category: meta.key,
        color: meta.color,
        icon: meta.icon,
        priority: meta.priority,
        address: displayAddr,
        geocode_query: geoQuery,
        time: timeStr,
        minutes_of_day: minutesOfDay,
      });
    }
  }
  return items;
}

function parseSapporo119Html(html: string): ScrapeResult {
  const plainAll = stripTags(html);
  const mUpd = plainAll.match(/(\d{4}年\d{1,2}月\d{1,2}日[\s\u3000]+\d{1,2}時\d{1,2}分現在)/);
  const updatedAt = mUpd?.[1] ? mUpd[1].replace(/[\s\u3000]+/g, " ").trim() : "取得時刻不明";

  // Slice sections by <h2>
  const h2Regex = /<h2[^>]*>([\s\S]*?)<\/h2>/gi;
  const headings: { title: string; start: number; headingIndex: number }[] = [];
  let match: RegExpExecArray | null;
  while ((match = h2Regex.exec(html)) !== null) {
    headings.push({
      title: stripTags(match[1] ?? "").replace(/[\s\u3000]+/g, " ").trim(),
      start: match.index + match[0].length,
      headingIndex: match.index,
    });
  }

  const sections: Record<string, string> = {};
  headings.forEach((h, i) => {
    const end = headings[i + 1]?.headingIndex ?? html.length;
    sections[h.title] = html.slice(h.start, end);
  });

  const findSection = (kw: string): string => {
    const key = Object.keys(sections).find((k) => k.includes(kw));
    return key ? sections[key] ?? "" : "";
  };

  // 1. 現在の災害出動
  const activeItems: Incident[] = [];
  const activeHtml = findSection("現在の災害出動");
  if (activeHtml) {
    const parts = stripTags(activeHtml).split(/〇([^\n]+)/);
    for (let i = 1; i < parts.length; i += 2) {
      const jur = (parts[i] ?? "").trim();
      const body = parts[i + 1] || "";
      activeItems.push(...parseBlockItems(body, jur, "active", "出動中"));
    }
  }

  // 2. 現在の救急出動
  const ambulance: AmbulanceStatus[] = [];
  const ambHtml = findSection("現在の救急出動");
  if (ambHtml) {
    const parts = stripTags(ambHtml).split(/〇([^\n]+)/);
    for (let i = 1; i < parts.length; i += 2) {
      const jur = (parts[i] ?? "").trim();
      const body = parts[i + 1] || "";
      const mToday = body.match(/本日の救急出動件数[\s\u3000]*(\d+)件/);
      const mActive = body.match(/現在出動中の救急車[\s\u3000]*(\d+)台/);
      ambulance.push({
        jurisdiction: jur,
        today_count: mToday?.[1] ? Number(mToday[1]) : 0,
        active_ambulances: mActive?.[1] ? Number(mActive[1]) : 0,
      });
    }
  }

  // 3. 過去の災害出動
  const todayItems: Incident[] = [];
  const yesterdayItems: Incident[] = [];
  let todayLabel = "本日";
  let yesterdayLabel = "昨日";

  const pastHtml = findSection("過去の災害出動");
  const tableMatch = pastHtml.match(/<table[\s\S]*?<\/table>/i);
  if (tableMatch) {
    const trMatches = tableMatch[0].match(/<tr[\s\S]*?<\/tr>/gi) || [];
    let currentJur = "札幌市";
    for (const tr of trMatches) {
      const tdMatches = tr.match(/<td[\s\S]*?<\/td>/gi) || [];
      if (!tdMatches.length) continue;
      const [td0, td1] = tdMatches;
      if (tdMatches.length === 2 && td0 !== undefined && td1 !== undefined) {
        const c0 = stripTags(td0);
        const c1 = stripTags(td1);
        if (c0.includes("本日") && c1.includes("昨日")) {
          todayLabel = c0.replace(/[\s\u3000]+/g, "").trim();
          yesterdayLabel = c1.replace(/[\s\u3000]+/g, "").trim();
          continue;
        }
        todayItems.push(...parseBlockItems(c0, currentJur, "today", todayLabel));
        yesterdayItems.push(...parseBlockItems(c1, currentJur, "yesterday", yesterdayLabel));
      } else if (tdMatches.length === 1 && td0 !== undefined) {
        const text = stripTags(td0).replace(/[\s\u3000]+/g, " ").trim();
        if (text.includes("〇")) {
          currentJur = text.replace(/^.*〇/, "").trim();
        }
      }
    }
  }

  const sortBucket = (arr: Incident[]) =>
    arr.sort((a, b) => (b.minutes_of_day - a.minutes_of_day) || (a.priority - b.priority));

  sortBucket(activeItems);
  sortBucket(todayItems);
  sortBucket(yesterdayItems);

  return {
    source_url: SAPPORO_119_URL,
    updated_at: updatedAt,
    fetched_at: Math.floor(Date.now() / 1000),
    today_label: todayLabel,
    yesterday_label: yesterdayLabel,
    active: activeItems,
    today: todayItems,
    yesterday: yesterdayItems,
    ambulance,
    stats: {},
  };
}

// 通常リクエストでキャッシュを使う期間
const SCRAPE_TTL_MS = 120_000;
// refresh=true でも、上流取得からこの時間内なら札幌市消防局サイトに取りに行かない
const MIN_FORCE_REFRESH_INTERVAL_MS = 30_000;

async function fetchSapporo119(forceRefresh: boolean): Promise<ScrapeResult> {
  const now = Date.now();
  // 上流から取得してからの経過時間（fetched_at は秒）
  const ageMs = (data: ScrapeResult) => now - data.fetched_at * 1000;

  if (scrapeMemCache.data) {
    if (!forceRefresh && now - scrapeMemCache.ts < SCRAPE_TTL_MS) {
      return scrapeMemCache.data;
    }
    if (forceRefresh && ageMs(scrapeMemCache.data) < MIN_FORCE_REFRESH_INTERVAL_MS) {
      return scrapeMemCache.data;
    }
  }

  // Edge Cache は同じロケーションの全 isolate で共有されるので、
  // 別の isolate が直近に取得していればそれを使う
  const cache = caches.default;
  const cacheReq = new Request("https://cache.internal/sapporo-119/v1");
  const cached = await cache.match(cacheReq);
  if (cached) {
    const data = await cached.json<ScrapeResult>();
    if (!forceRefresh || ageMs(data) < MIN_FORCE_REFRESH_INTERVAL_MS) {
      scrapeMemCache = { ts: now, data };
      return data;
    }
  }

  const resp = await fetch(SAPPORO_119_URL, {
    headers: { "User-Agent": "Sapporo119Radar/1.0 (Cloudflare Workers)" },
  });
  if (!resp.ok) {
    if (scrapeMemCache.data) return scrapeMemCache.data;
    throw new Error(`Upstream HTTP ${resp.status}`);
  }
  const html = await resp.text();
  const data = parseSapporo119Html(html);

  scrapeMemCache = { ts: now, data };
  await cache.put(
    cacheReq,
    new Response(JSON.stringify(data), {
      headers: {
        "Content-Type": "application/json; charset=utf-8",
        "Cache-Control": "public, max-age=120",
      },
    })
  );
  return data;
}

async function geocodeOne(query: string): Promise<GeocodeEntry | null> {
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

async function geocodeIncidents(incidents: Incident[]): Promise<GeocodedIncident[]> {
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

function haversineKm(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const toRad = (d: number) => (d * Math.PI) / 180;
  const R = 6371.0;
  const dp = toRad(lat2 - lat1);
  const dl = toRad(lng2 - lng1);
  const a =
    Math.sin(dp / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dl / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(a));
}

function cardinalDirection(lat1: number, lng1: number, lat2: number, lng2: number): string {
  const dy = lat2 - lat1;
  const dx = (lng2 - lng1) * Math.cos((lat1 * Math.PI) / 180);
  const angle = ((Math.atan2(dx, dy) * 180) / Math.PI + 360) % 360;
  const dirs = ["北", "北東", "東", "南東", "南", "南西", "西", "北西"];
  return dirs[Math.floor((angle + 22.5) / 45) % 8] ?? "北";
}

function attachDistance(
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

function buildBriefing(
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

// 国土地理院 AddressSearch を呼ぶ。上流エラーやタイムアウトは例外にする
// （「住所が見つからない」と「検索できなかった」を区別するため）
async function searchGsiAddress(query: string): Promise<GsiAddressResult[]> {
  const resp = await fetch(`${GSI_SEARCH_URL}?q=${encodeURIComponent(query)}`, {
    signal: AbortSignal.timeout(8000),
  });
  if (!resp.ok) throw new Error(`GSI AddressSearch HTTP ${resp.status}`);
  const results = await resp.json<unknown>();
  return Array.isArray(results) ? (results as GsiAddressResult[]) : [];
}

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
