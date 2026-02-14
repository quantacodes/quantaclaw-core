/**
 * Authentication middleware for the SaaS control plane API.
 *
 * Uses a simple bearer token for internal API access.
 * The LS webhook endpoint has its own signature verification.
 */

import type { Context, Next } from "hono";
import { timingSafeEqual } from "crypto";

/**
 * API key authentication middleware.
 * Expects: Authorization: Bearer <api-key>
 *
 * SECURITY:
 * - No default fallback key — refuses all requests if env var unset
 * - Constant-time comparison to prevent timing attacks
 * - Strict Bearer scheme parsing
 */
export async function apiKeyAuth(c: Context, next: Next) {
  const apiKey = process.env["SEO_SAAS_API_KEY"];

  if (!apiKey) {
    console.error("FATAL: SEO_SAAS_API_KEY not set. Refusing all requests.");
    return c.json({ error: "Server misconfigured" }, 503);
  }

  const authHeader = c.req.header("Authorization");
  if (!authHeader) {
    return c.json({ error: "Missing Authorization header" }, 401);
  }

  // Strict Bearer scheme parsing
  const [scheme, token] = authHeader.split(" ", 2);
  if (scheme !== "Bearer" || !token) {
    return c.json({ error: "Invalid Authorization format. Expected: Bearer <token>" }, 401);
  }

  // Constant-time comparison to prevent timing attacks
  const encoder = new TextEncoder();
  const a = encoder.encode(token);
  const b = encoder.encode(apiKey);

  if (a.length !== b.length || !timingSafeEqual(a, b)) {
    return c.json({ error: "Invalid API key" }, 403);
  }

  await next();
}
