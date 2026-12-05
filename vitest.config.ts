import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

// テストは Miniflare 上の Workers ランタイム（workerd）で実行される
export default defineConfig({
  plugins: [
    cloudflareTest({
      // CI ではリモートのプロキシセッションを張らない
      remoteBindings: false,
      wrangler: { configPath: "./wrangler.jsonc" },
    }),
  ],
  test: {
    include: ["test/**/*.test.ts"],
  },
});
