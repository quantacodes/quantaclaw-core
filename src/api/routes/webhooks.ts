/**
 * Webhook Routes - Paddle only
 */

import { Hono } from 'hono';
import { handlePaddleWebhook } from '../webhooks/paddle.js';

const rateLimiter = new Map<string, { count: number; resetAt: number }>();
const RATE_LIMIT_MAX = 10;

function isRateLimited(ip: string) {
  const now = Date.now();
  const entry = rateLimiter.get(ip);
  if (!entry || now > entry.resetAt) {
    rateLimiter.set(ip, { count: 1, resetAt: now + 60000 });
    return { limited: false, remaining: RATE_LIMIT_MAX - 1 };
  }
  if (entry.count >= RATE_LIMIT_MAX) return { limited: true, remaining: 0 };
  entry.count++;
  return { limited: false, remaining: RATE_LIMIT_MAX - entry.count };
}

setInterval(() => {
  const now = Date.now();
  for (const [ip, entry] of rateLimiter.entries()) {
    if (now > entry.resetAt) rateLimiter.delete(ip);
  }
}, 5 * 60 * 1000);

const app = new Hono();

app.use('*', async (c, next) => {
  const ip = c.req.header('CF-Connecting-IP') || 'unknown';
  const { limited, remaining } = isRateLimited(ip);
  c.header('X-RateLimit-Limit', RATE_LIMIT_MAX.toString());
  c.header('X-RateLimit-Remaining', remaining.toString());
  if (limited) return c.json({ error: 'Rate limit exceeded' }, 429);
  await next();
});

// Paddle webhook
app.post('/paddle', async (c) => {
  const rawBody = await c.req.text();
  const body = JSON.parse(rawBody);
  const signature = c.req.header('Paddle-Signature') || '';

  const result = await handlePaddleWebhook(body, signature, rawBody, {
    db: c.env.DB,
    webhookSecret: c.env.PADDLE_WEBHOOK_SECRET,
    alertTelegramBotToken: c.env.ALERT_TELEGRAM_BOT_TOKEN,
    alertTelegramChatId: c.env.ALERT_TELEGRAM_CHAT_ID,
    hetznerApiToken: c.env.HETZNER_API_TOKEN,
    hetznerSnapshotId: c.env.HETZNER_SNAPSHOT_ID,
    sshKeyId: c.env.HETZNER_SSH_KEY_ID,
  });

  if (result.error?.includes('signature')) return c.json(result, 401);
  return c.json(result);
});

export default app;
