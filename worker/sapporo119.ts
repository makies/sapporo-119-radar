import type { AmbulanceStatus, Incident, IncidentMeta, IncidentStatus, ScrapeResult } from "./types";

export const SAPPORO_119_URL = "https://www.119.city.sapporo.jp/saigai/sghp.html";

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

// Per-isolate in-memory cache
let scrapeMemCache: { ts: number; data: ScrapeResult | null } = { ts: 0, data: null };

/** テスト用: isolate 内のメモリキャッシュを捨てる */
export function resetScrapeCacheForTesting(): void {
  scrapeMemCache = { ts: 0, data: null };
}

export function classifyIncident(rawType: string): IncidentMeta {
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

export function normalizeAddress(jurisdiction: string, rawAddress: string): [display: string, geocodeQuery: string] {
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

export function stripTags(html: string): string {
  return html
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(tr|p|div|h\d|li)>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">");
}

export function parseBlockItems(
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

export function parseSapporo119Html(html: string): ScrapeResult {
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
export const SCRAPE_TTL_MS = 120_000;
// refresh=true でも、上流取得からこの時間内なら札幌市消防局サイトに取りに行かない
export const MIN_FORCE_REFRESH_INTERVAL_MS = 30_000;

export async function fetchSapporo119(forceRefresh: boolean): Promise<ScrapeResult> {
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
