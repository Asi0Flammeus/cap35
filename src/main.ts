import { join } from "node:path";
import { createApp } from "./app";

const port = Number(process.env.PORT ?? 4455);
const root = join(import.meta.dir, "..");

const app = await createApp({
  dbPath: process.env.DB_PATH ?? join(root, "data", "cap35.db"),
  publicDir: join(root, "public"),
  adminDir: join(root, "admin"),
  origin: process.env.PUBLIC_ORIGIN ?? `http://localhost:${port}`,
  adminUsers: new Set(
    (process.env.ADMIN_USERS ?? "")
      .split(",")
      .map((s) => s.normalize("NFC").trim().toLowerCase())
      .filter(Boolean),
  ),
  annotationsToken: process.env.ANNOTATIONS_TOKEN || undefined,
});

const server = Bun.serve({
  port,
  hostname: "0.0.0.0",
  development: false,
  maxRequestBodySize: 300 * 1024,
  fetch: (req, srv) => app.fetch(req, srv.requestIP(req)?.address),
  error: () => new Response("Erreur serveur", { status: 500, headers: { "Content-Type": "text/plain; charset=utf-8" } }),
});

const stop = () => {
  server.stop();
  app.close();
  process.exit(0);
};
process.on("SIGTERM", stop);
process.on("SIGINT", stop);
console.log(`cap35 listening on ${port}`);
