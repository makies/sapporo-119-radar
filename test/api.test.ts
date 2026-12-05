import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import worker from "../worker/index";
import { gsiOk, mockClock, setupMocks } from "./helpers";

// 静的アセットはパスを返すだけのスタブにする
const env = {
  ASSETS: { fetch: async (req: Request) => new Response(`asset:${new URL(req.url).pathname}`) },
} as unknown as Env;

async function get(path: string, init?: RequestInit): Promise<Response> {
  return worker.fetch(new Request(`https://radar.example${path}`, init), env);
}
async function getJson<T = any>(path: string): Promise<{ status: number; body: T }> {
  const res = await get(path);
  return { status: res.status, body: (await res.json()) as T };
}
/** フロントと同じく JSON ボディで POST する */
async function post(path: string, body: unknown = {}): Promise<Response> {
  return get(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
}
async function postJson<T = any>(path: string, body: unknown = {}): Promise<{ status: number; body: T }> {
  const res = await post(path, body);
  return { status: res.status, body: (await res.json()) as T };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("GET /api/health", () => {
  it("ok を返す", async () => {
    setupMocks();
    expect(await getJson("/api/health")).toEqual({
      status: 200,
      body: { status: "ok", runtime: "cloudflare-workers" },
    });
  });
});

describe("GET /api/dispatches", () => {
  it("出動情報に距離・ブリーフィングを付けて返す", async () => {
    setupMocks();
    const { status, body } = await postJson("/api/dispatches", { lat: 43.0687, lng: 141.3508, radius_km: 3, home_label: "自宅" });
    expect(status).toBe(200);
    expect(body.updated_at).toBe("2026年12月5日 15時30分現在");
    expect(body.home).toEqual({ lat: 43.0687, lng: 141.3508, radius_km: 3, label: "自宅" });
    expect(body.active).toHaveLength(3);
    expect(body.today).toHaveLength(2);
    expect(body.yesterday).toHaveLength(3);
    for (const item of body.active) {
      expect(typeof item.lat).toBe("number");
      expect(typeof item.distance_km).toBe("number");
      expect(item.direction).toMatch(/^(北|北東|東|南東|南|南西|西|北西)$/);
    }
    expect(["safe", "caution", "warning", "danger"]).toContain(body.briefing.level);
    expect(body.ambulance[0]).toEqual({ jurisdiction: "札幌市消防局", today_count: 312, active_ambulances: 41 });
  });

  it("住所が見つからないときは区・市の代表地点にフォールバックする", async () => {
    setupMocks({ gsi: () => Response.json([]) });
    const { body } = await postJson("/api/dispatches");
    const item = body.active.find((x: any) => x.address === "中央区北1条西2丁目付近");
    expect(item).toMatchObject({ lat: 43.0554, lng: 141.341, matched_title: "中央区（代表地点）", approximate: true });
  });

  it("radius_km=0 は全域として扱う", async () => {
    setupMocks();
    const { body } = await postJson("/api/dispatches", { radius_km: 0 });
    expect(body.home.radius_km).toBe(0);
    expect(body.active.every((x: any) => x.in_radius)).toBe(true);
    expect(body.briefing.headline).toContain("札幌圏全域");
  });

  it("radius_km が数値でなければ 3km にする", async () => {
    setupMocks();
    const { body } = await postJson("/api/dispatches", { radius_km: "abc" });
    expect(body.home.radius_km).toBe(3);
    expect(body.briefing.headline).toContain("半径3km");
  });

  it("上流がエラーでキャッシュもなければ 502", async () => {
    setupMocks({ upstreamStatus: 503 });
    const { status, body } = await postJson("/api/dispatches");
    expect(status).toBe(502);
    expect(body.error).toContain("503");
  });

  describe("上流へのアクセス回数", () => {
    let clock: ReturnType<typeof mockClock>;
    beforeEach(() => {
      clock = mockClock();
    });

    it("通常リクエストは 120 秒キャッシュする", async () => {
      const { calls } = setupMocks();
      await post("/api/dispatches");
      clock.advance(60_000);
      await post("/api/dispatches");
      expect(calls.upstream).toBe(1);
    });

    it("refresh=true でも前回取得から 30 秒以内なら上流に取りに行かない", async () => {
      const { calls } = setupMocks();
      await post("/api/dispatches");
      for (let i = 0; i < 5; i++) await post("/api/dispatches", { refresh: true });
      expect(calls.upstream).toBe(1);

      clock.advance(31_000);
      await post("/api/dispatches", { refresh: true });
      expect(calls.upstream).toBe(2);
    });

    it("メモリキャッシュが空でも Edge Cache の新しいデータを使う（別 isolate を想定）", async () => {
      const { calls } = setupMocks();
      await post("/api/dispatches");
      // 別 isolate を想定してメモリキャッシュだけ捨てる
      const { resetScrapeCacheForTesting } = await import("../worker/sapporo119");
      resetScrapeCacheForTesting();
      clock.advance(10_000);
      await post("/api/dispatches", { refresh: true });
      expect(calls.upstream).toBe(1);
    });

    it("ジオコーディングの結果はキャッシュし、同じ住所を何度も問い合わせない", async () => {
      const { calls } = setupMocks();
      await post("/api/dispatches");
      const first = calls.gsi.length;
      expect(first).toBeGreaterThan(0);
      clock.advance(130_000);
      await post("/api/dispatches");
      expect(calls.gsi.length).toBe(first);
    });
  });
});

describe("GET /api/geocode", () => {
  it("検索結果を返す", async () => {
    setupMocks();
    const { status, body } = await postJson("/api/geocode", { q: "中央区北1条西2丁目" });
    expect(status).toBe(200);
    expect(body.results).toHaveLength(1);
    expect(body.results[0].title).toBe("北海道札幌市中央区北1条西2丁目");
  });

  it("札幌を含まない住所は「北海道札幌市」を付けて検索し、0件なら元の文字列で再検索する", async () => {
    const { calls } = setupMocks({ gsi: () => Response.json([]) });
    await post("/api/geocode", { q: "福住" });
    expect(calls.gsi).toEqual(["北海道札幌市福住", "福住"]);
  });

  it("座標のない結果は除外する", async () => {
    setupMocks({
      gsi: (q) =>
        Response.json([
          { geometry: {}, properties: { title: "座標なし" } },
          { geometry: { coordinates: [141.35, 43.06] }, properties: { title: q } },
        ]),
    });
    const { body } = await postJson("/api/geocode", { q: "札幌市中央区" });
    expect(body.results.map((r: any) => r.title)).toEqual(["札幌市中央区"]);
  });

  it("空のクエリは空の結果", async () => {
    const { calls } = setupMocks();
    expect((await postJson("/api/geocode", { q: "" })).body).toEqual({ query: "", results: [] });
    expect(calls.gsi).toEqual([]);
  });

  it("国土地理院が失敗したら 502 を返し、内部エラーの詳細は返さない", async () => {
    const errorLog = vi.spyOn(console, "error").mockImplementation(() => {});
    setupMocks({ gsi: () => new Response("err", { status: 500 }) });
    const { status, body } = await postJson("/api/geocode", { q: "札幌市中央区" });
    expect(status).toBe(502);
    expect(body).toEqual({ query: "札幌市中央区", results: [], error: "住所検索サービスに接続できませんでした" });
    expect(errorLog).toHaveBeenCalledOnce();
    // 住所はログに出さない
    expect(JSON.stringify(errorLog.mock.calls)).not.toContain("札幌市中央区");
  });
});

describe("GET（古いクライアント向けの互換）", () => {
  it("/api/dispatches はクエリ文字列でも受け付ける", async () => {
    setupMocks();
    const { status, body } = await getJson("/api/dispatches?lat=43.0687&lng=141.3508&radius_km=0&home_label=自宅");
    expect(status).toBe(200);
    expect(body.home).toEqual({ lat: 43.0687, lng: 141.3508, radius_km: 0, label: "自宅" });
    expect(body.briefing.headline).toContain("札幌圏全域");
  });

  it("/api/geocode はクエリ文字列でも受け付ける", async () => {
    setupMocks();
    const { body } = await getJson("/api/geocode?q=" + encodeURIComponent("中央区北1条西2丁目"));
    expect(body.results[0].title).toBe("北海道札幌市中央区北1条西2丁目");
  });

  it("refresh=true の30秒制限は GET でも効く", async () => {
    mockClock();
    const { calls } = setupMocks();
    await get("/api/dispatches");
    await get("/api/dispatches?refresh=true");
    expect(calls.upstream).toBe(1);
  });
});

describe("API 共通", () => {
  it("API のレスポンスは Cache-Control: no-store", async () => {
    setupMocks();
    for (const path of ["/api/health", "/api/dispatches", "/api/geocode?q="]) {
      expect((await get(path)).headers.get("Cache-Control")).toBe("no-store");
    }
    expect((await post("/api/dispatches")).headers.get("Cache-Control")).toBe("no-store");
  });

  it("GET・POST 以外のメソッドは API として扱わない", async () => {
    const { calls } = setupMocks();
    const res = await get("/api/dispatches", { method: "PUT", body: "{}" });
    expect(await res.text()).toBe("asset:/api/dispatches");
    expect(calls.upstream).toBe(0);
  });

  it("POST のボディが JSON オブジェクトでなければ 400", async () => {
    const { calls } = setupMocks();
    for (const body of ["not json", "[1,2]", "null"]) {
      const res = await get("/api/dispatches", { method: "POST", headers: { "Content-Type": "application/json" }, body });
      expect(res.status).toBe(400);
    }
    expect((await get("/api/geocode", { method: "POST", body: "x" })).status).toBe(400);
    expect(calls.upstream).toBe(0);
  });
});

describe("静的アセット", () => {
  it.each([
    ["/", "asset:/"],
    ["/mobile", "asset:/mobile.html"],
    ["/static/app.js", "asset:/app.js"],
  ])("%s → %s", async (path, expected) => {
    setupMocks();
    expect(await (await get(path)).text()).toBe(expected);
  });
});
