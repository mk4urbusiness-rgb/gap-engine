import index from "../public/index.html";
import { buildRoutes } from "./app.ts";

const port = Number(process.env.PORT ?? 3000);

const server = Bun.serve({
  port,
  // LLM reviews routinely run past Bun's 10s default before the first byte is sent.
  idleTimeout: 255,
  routes: buildRoutes(index),
  fetch() {
    return Response.json({ error: "Not found" }, { status: 404 });
  },
  development: process.env.NODE_ENV !== "production",
});

console.log(`Gap engine running at ${server.url}`);
