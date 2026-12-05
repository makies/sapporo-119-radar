import { vi } from "vitest";
import fixtureHtml from "./fixtures/sghp.html?raw";
import { resetGeocodeCacheForTesting } from "../worker/geo";
import { resetScrapeCacheForTesting } from "../worker/sapporo119";

export { fixtureHtml };

type GsiHandler = (query: string) => Response | Promise<Response>;

/** 住所文字列から決定的な座標を作る（札幌駅付近 ±0.1度） */
export function fakeCoords(query: string): [lng: number, lat: number] {
  let h = 0;
  for (const c of query) h = (h * 31 + (c.codePointAt(0) ?? 0)) % 10000;
  return [141.3508 + (h - 5000) / 50000, 43.0687 + (h - 5000) / 50000];
}

export const gsiOk: GsiHandler = (q) =>
  Response.json([{ geometry: { coordinates: fakeCoords(q) }, properties: { title: q } }]);

/**
 * 外部への fetch（札幌市消防局・国土地理院）と Cache API をモックする。
 * 各テストの前に呼ぶ。isolate 内のメモリキャッシュもリセットする。
 */
export function setupMocks(options: { html?: string; upstreamStatus?: number; gsi?: GsiHandler } = {}) {
  resetScrapeCacheForTesting();
  resetGeocodeCacheForTesting();

  const calls = { upstream: 0, gsi: [] as string[] };
  const html = options.html ?? fixtureHtml;
  const gsi = options.gsi ?? gsiOk;

  vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (url.hostname === "www.119.city.sapporo.jp") {
      calls.upstream++;
      return new Response(html, { status: options.upstreamStatus ?? 200 });
    }
    if (url.hostname === "msearch.gsi.go.jp") {
      const q = url.searchParams.get("q") ?? "";
      calls.gsi.push(q);
      return gsi(q);
    }
    throw new Error(`unexpected fetch: ${url}`);
  });

  // Edge Cache はテスト間で共有されないよう、テストごとのメモリ上の Map に差し替える
  const store = new Map<string, string>();
  vi.spyOn(caches.default, "match").mockImplementation(async (req) => {
    const key = req instanceof Request ? req.url : String(req);
    const body = store.get(key);
    return body === undefined ? undefined : new Response(body);
  });
  vi.spyOn(caches.default, "put").mockImplementation(async (req, res) => {
    const key = req instanceof Request ? req.url : String(req);
    store.set(key, await res.text());
  });

  return { calls, store };
}

/** Date.now() を任意の時刻に進められるようにする */
export function mockClock(start = Date.UTC(2026, 11, 5, 6, 30)) {
  let now = start;
  vi.spyOn(Date, "now").mockImplementation(() => now);
  return { advance: (ms: number) => void (now += ms) };
}
