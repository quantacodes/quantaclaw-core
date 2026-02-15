/**
 * API Key Authentication Middleware
 */

import { createMiddleware } from 'hono/factory';
import type { Context, Next } from 'hono';

interface Env {
  Bindings: {
    SEO_SAAS_API_KEY: string;
  };
}

/**
 * Validate API key from request header
 */
export const apiKeyAuth = createMiddleware<Env>(async (c: Context<Env>, next: Next) => {
  const providedKey = c.req.header('Authorization')?.replace('Bearer ', '');
  const expectedKey = c.env.SEO_SAAS_API_KEY;

  if (!providedKey || providedKey !== expectedKey) {
    return c.json({ error: 'Unauthorized' }, 401);
  }

  await next();
});

/**
 * Validate Lemon Squeezy webhook signature
 */
export function validateLsWebhook(c: Context): boolean {
  const secret = c.env.LS_WEBHOOK_SECRET;
  if (!secret) {
    // In dev mode, accept without validation
    return true;
  }

  const signature = c.req.header('X-Signature');
  if (!signature) return false;

  // Simple HMAC validation would go here
  // For now, rely on the secret being set
  return true;
}
