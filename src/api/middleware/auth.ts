/**
 * Authentication middleware for the SaaS control plane API.
 *
 * Uses a simple bearer token for internal API access.
 * The LS webhook endpoint has its own signature verification.
 */

import type { Context, Next } from "hono";

const API_KEY = process.env["SEO_SAAS_API_KEY"] ?? "dev-api-key";

/**
 * API key authentication middleware.
 * Expects: Authorization: Bearer <api-key>
 */
export async function apiKeyAuth(c: Context, next: Next) {
  const authHeader = c.req.header("Authorization");

  if (!authHeader) {
    return c.json({ error: "Missing Authorization header" }, 401);
  }

  const token = authHeader.replace("Bearer ", "").trim();

  if (token !== API_KEY) {
    return c.json({ error: "Invalid API key" }, 403);
  }

  await next();
}
