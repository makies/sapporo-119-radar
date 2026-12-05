# サイレンレーダー札幌 (Sapporo 119 Live Radar)

札幌圏6消防本部（札幌市・江別市・千歳市・恵庭市・北広島市・石狩北部地区消防事務組合）の消防出動情報をリアルタイム取得し、地図上に可視化＋自宅/指定エリア周辺の距離・方角・状況ブリーフィングを表示する Web アプリ（PWA対応）です。

「札幌すごいAIハッカソン 2026冬」（テーマ：「1年前の自分が、喉から手が出るほど欲しかったものを作れ」）にて制作しました。

## デモURL
- **本番アプリ (Cloudflare Workers)**: https://sapporo-119-radar.makies.workers.dev
- **スマホシミュレーター表示**: https://sapporo-119-radar.makies.workers.dev/mobile

## 主な機能
- **リアルタイム出動マップ**: 札幌市消防局の公式出動情報ページから現在出動・本日/昨日の履歴・救急車出動台数を自動取得＆国土地理院タイル / OpenStreetMap / ダーク地図にプロット
- **高精度ジオコーディング**: 国土地理院 AddressSearch API で「◯条◯丁目」住所を緯度経度に変換（Cloudflare Edge Cache でキャッシュ）
- **自宅・監視エリア設定**: 住所検索・現在地・プリセット・地図クリックで監視地点を設定し、半径（1〜10km / 全域）内の出動を強調表示・距離＆方角計算
- **状況ブリーフィング & 音声読み上げ**: 「今サイレン聞こえた！」ボタンで最寄り事案へ即ジャンプ＆日本語音声読み上げ
- **ライト／ダークモード切替・PWA対応・デモシミュレーション機能**

## 構成
- `worker/`: Cloudflare Workers バックエンド（TypeScript）
  - `index.ts`: エントリポイント（[Hono](https://hono.dev/)。`/api` と静的アセットの振り分け）
  - `api.ts`: `/api/*` のルート
  - `sapporo119.ts`: 消防出動情報ページの取得・パース・キャッシュ
  - `geo.ts`: ジオコーディング（国土地理院）・距離/方角計算
  - `briefing.ts`: 状況ブリーフィング文の生成
  - `types.ts`: 型定義
- `wrangler.jsonc`: Cloudflare Workers + Static Assets 設定
- `static/`: フロントエンド（HTML / CSS / JS / Leaflet / PWA manifest）
- `test/`: Worker のテスト（Vitest + `@cloudflare/vitest-plugin` で Workers ランタイム上で実行。外部への fetch はモック）

## ローカル実行・デプロイ

### ローカルで実行
```bash
npm install
npm run cf-typegen   # wrangler.jsonc から型定義 worker-configuration.d.ts を生成
npm run dev          # http://localhost:8787
npm run typecheck    # 型チェック（CI でも実行）
npm test             # テスト（CI でも実行）
```

`wrangler.jsonc` のバインディングを変えたら `npm run cf-typegen` を再実行してください。

### Cloudflare Workers へデプロイ
`main` ブランチへの push で GitHub Actions から自動デプロイされます。手動で行う場合:
```bash
# .env に CLOUDFLARE_API_TOKEN=... を設定
set -a && source .env && set +a
npx wrangler deploy
```

## データ出典・免責
- 出典: [札幌市消防局 消防出動情報](https://www.119.city.sapporo.jp/saigai/sghp.html)
- 地図・住所検索: [国土地理院](https://maps.gsi.go.jp/)
- 表示には数分の遅延や位置誤差がある場合があります。緊急時は公式情報・119番をご確認ください。
