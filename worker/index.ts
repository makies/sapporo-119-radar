import { Hono } from "hono";
import { api } from "./api";

const app = new Hono<{ Bindings: Env }>();

app.route("/api", api);

// 静的アセット（./static）
app.get("/mobile", (c) => c.env.ASSETS.fetch(new Request(new URL("/mobile.html", c.req.url), c.req.raw)));
app.get("/static/*", (c) => {
  const url = new URL(c.req.url);
  return c.env.ASSETS.fetch(new Request(new URL(url.pathname.replace(/^\/static/, ""), url.origin), c.req.raw));
});
app.all("*", (c) => c.env.ASSETS.fetch(c.req.raw));

export default app;
