import { app } from "./src/api/server.ts";
const port = parseInt(process.env["SEO_SAAS_PORT"] ?? "4100", 10);
Bun.serve({ fetch: app.fetch, port });
console.log(`🦐 API running on http://localhost:${port}`);
