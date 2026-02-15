/**
 * Admin Routes
 */

import { Hono } from 'hono';
import { reconcileData } from '../admin/reconcile.js';
import { runReaper } from '../admin/reaper.js';
import { alertReconciliationIssues } from '../../services/alerts.js';
import { countCustomers, listDeploymentsByState } from '../../db/queries-d1.js';

const app = new Hono();

// GET /api/admin/reconcile
app.get('/reconcile', async (c) => {
  const db = c.env.DB;
  const autoFix = c.req.query('autoFix') === 'true';
  const result = await reconcileData(db, { autoFix });

  if (result.issues.length > 0) {
    await alertReconciliationIssues(result.issues, {
      alertTelegramBotToken: c.env.ALERT_TELEGRAM_BOT_TOKEN,
      alertTelegramChatId: c.env.ALERT_TELEGRAM_CHAT_ID,
    });
  }

  return c.json(result);
});

// GET /api/admin/stats
app.get('/stats', async (c) => {
  const db = c.env.DB;

  const [total, active, pending, cancelled] = await Promise.all([
    countCustomers(db),
    countCustomers(db, { status: 'active' }),
    countCustomers(db, { status: 'pending' }),
    countCustomers(db, { status: 'cancelled' }),
  ]);

  return c.json({
    total,
    active,
    pending,
    cancelled,
    churned: cancelled,
  });
});

// POST /api/admin/reaper
// Cleans up stale deployments and orphaned resources
app.post('/reaper', async (c) => {
  const db = c.env.DB;
  
  const result = await runReaper({
    db,
    hetznerApiToken: c.env.HETZNER_API_TOKEN,
    alertTelegramBotToken: c.env.ALERT_TELEGRAM_BOT_TOKEN,
    alertTelegramChatId: c.env.ALERT_TELEGRAM_CHAT_ID,
  });

  return c.json(result);
});

// GET /api/admin/deployments
// List deployments with optional status filter
app.get('/deployments', async (c) => {
  const db = c.env.DB;
  const status = c.req.query('status');
  
  let deployments;
  if (status) {
    deployments = await listDeploymentsByState(db, status);
  } else {
    // Get all deployments - you'd need to add a listAllDeployments function
    deployments = await listDeploymentsByState(db, 'active', 'creating', 'failed', 'deleted');
  }

  return c.json({ deployments });
});

// POST /api/admin/deployments/:id/delete
// Force delete a deployment and its server
app.post('/deployments/:id/delete', async (c) => {
  const db = c.env.DB;
  const deploymentId = c.req.param('id');
  
  const { deleteServer } = await import('../../provisioning/hetzner.js');
  
  try {
    await deleteServer(db, deploymentId, c.env.HETZNER_API_TOKEN);
    return c.json({ success: true, message: 'Deployment deleted' });
  } catch (err: any) {
    return c.json({ success: false, error: err.message }, 500);
  }
});

export default app;
