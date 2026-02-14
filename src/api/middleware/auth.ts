/**
 * Authentication middleware for the SaaS control plane API.
 *
 * Uses a simple bearer token for internal API access.
 * The LS webhook endpoint has its own signature verification.
 */

import type { Context, Next } from "hono";
import { timingSafeEqual } from "crypto";

/**
 * Get API keys from environment variables.
 * Supports both single key (SEO_SAAS_API_KEY) and multiple keys (SEO_SAAS_API_KEYS).
 */
function getApiKeys(): string[] {
  const plural = process.env["SEO_SAAS_API_KEYS"];
  if (plural) return plural.split(",").map(k => k.trim()).filter(Boolean);
  
  const singular = process.env["SEO_SAAS_API_KEY"];
  if (singular) return [singular];
  
  return [];
}

/**
 * API key authentication middleware.
 * Expects: Authorization: Bearer <api-key>
 *
 * SECURITY:
 * - No default fallback key — refuses all requests if env var unset
 * - Constant-time comparison to prevent timing attacks
 * - Strict Bearer scheme parsing
 * - Supports multiple API keys via SEO_SAAS_API_KEYS (comma-separated)
 */
export async function apiKeyAuth(c: Context, next: Next) {
  const apiKeys = getApiKeys();

  if (apiKeys.length === 0) {
    console.error("FATAL: SEO_SAAS_API_KEY or SEO_SAAS_API_KEYS not set. Refusing all requests.");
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

  // Constant-time comparison against each API key
  const encoder = new TextEncoder();
  const tokenBytes = encoder.encode(token);
  
  let validKey = false;
  for (const apiKey of apiKeys) {
    const keyBytes = encoder.encode(apiKey);
    if (tokenBytes.length === keyBytes.length && timingSafeEqual(tokenBytes, keyBytes)) {
      validKey = true;
      break;
    }
  }

  if (!validKey) {
    return c.json({ error: "Invalid API key" }, 403);
  }

  await next();
}
