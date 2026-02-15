/**
 * Cloudflare Workers Entry Point
 * 
 * QuantaClaw Core - SEO Agent SaaS Control Plane
 * 
 * Customer provides their own:
 * - Anthropic API key (BYOK)
 * - Telegram Bot token (they create via BotFather)
 * - Model choice
 * 
 * We provide:
 * - VPS hosting (Hetzner)
 * - Agent runtime (OpenClaw)
 */

import { Hono } from 'hono';
import { cors } from 'hono/cors';
import { apiKeyAuth } from './api/middleware/auth.js';

import healthRoutes from './api/routes/health.js';
import provisionRoutes from './api/routes/provision.js';
import deployRoutes from './api/routes/deploy.js';
import customerRoutes from './api/routes/customers.js';
import webhookRoutes from './api/routes/webhooks.js';
import adminRoutes from './api/routes/admin.js';
import agentRoutes from './api/routes/agents.js';

type Bindings = {
  DB: D1Database;
  
  // Required secrets
  HETZNER_API_TOKEN: string;
  HETZNER_SNAPSHOT_ID: string;
  SEO_SAAS_API_KEY: string;
  PADDLE_WEBHOOK_SECRET: string;
  
  // Optional
  HETZNER_SSH_KEY_ID?: string;
  ALERT_TELEGRAM_BOT_TOKEN?: string;
  ALERT_TELEGRAM_CHAT_ID?: string;
};

const app = new Hono<{ Bindings: Bindings }>();

app.use('*', cors({
  origin: ['https://seomcp.dev', 'https://www.seomcp.dev', 'http://localhost:3000'],
  credentials: true,
  allowMethods: ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS'],
  allowHeaders: ['Content-Type', 'Authorization', 'Accept'],
}));

app.use('*', async (c, next) => {
  const reqId = c.req.header('X-Request-Id') || crypto.randomUUID().slice(0, 8);
  c.header('X-Request-Id', reqId);
  await next();
});

app.use('*', async (c, next) => {
  const start = Date.now();
  await next();
  const ms = Date.now() - start;
  const status = c.res.status;
  
  if (c.req.path !== '/health') {
    console.log(JSON.stringify({
      level: status >= 500 ? 'error' : status >= 400 ? 'warn' : 'info',
      msg: 'request',
      ts: new Date().toISOString(),
      method: c.req.method,
      path: c.req.path,
      status,
      ms,
      reqId: c.res.headers.get('X-Request-Id'),
    }));
  }
});

app.use('*', async (c, next) => {
  await next();
  c.header('X-Content-Type-Options', 'nosniff');
  c.header('X-Frame-Options', 'DENY');
  c.header('Referrer-Policy', 'strict-origin-when-cross-origin');
});

// Public routes
app.route('/', healthRoutes);

// Protected API routes
const api = new Hono<{ Bindings: Bindings }>();
api.use('*', apiKeyAuth);
api.route('/provision', provisionRoutes);
api.route('/deploy', deployRoutes);
api.route('/customers', customerRoutes);
api.route('/admin', adminRoutes);
app.route('/api', api);

// Webhooks
app.route('/webhooks', webhookRoutes);

// Agent routes (from customer VPS)
app.route('/agent', agentRoutes);

// Error handling
app.onError((err, c) => {
  const reqId = c.res.headers.get('X-Request-Id') || 'unknown';
  console.error(JSON.stringify({
    level: 'error',
    msg: 'unhandled_error',
    ts: new Date().toISOString(),
    reqId,
    path: c.req.path,
    error: err.message,
  }));
  return c.json({ error: 'Internal server error', reqId }, 500);
});

app.notFound((c) => c.json({ error: 'Not found' }, 404));

export default app;
