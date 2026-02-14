/**
 * Authentication middleware for the SaaS control plane API.
 *
 * Uses a simple bearer token for internal API access.
 * The LS webhook endpoint has its own signature verification.
 */

import type { Context, Next } from "hono";

/**
 * API key authentication middleware.
 * Expects: Authorization: Bearer <api-key>
 * Reads API key lazily from env (supports test overrides).
 */
export async function apiKeyAuth(c: Context, next: Next) {
  const apiKey = process.env["SEO_SAAS_API_KEY"] ?? "dev-api-key";
  const authHeader = c.req.header("Authorization");

  if (!authHeader) {
    return c.json({ error: "Missing Authorization header" }, 401);
  }

  const token = authHeader.replace("Bearer ", "").trim();

  if (token !== apiKey) {
    return c.json({ error: "Invalid API key" }, 403);
  }

  await next();
}
