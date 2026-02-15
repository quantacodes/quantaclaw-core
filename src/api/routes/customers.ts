/**
 * Customer Routes
 */

import { Hono } from 'hono';
import { zValidator } from '@hono/zod-validator';
import { z } from 'zod';
import {
  getCustomerById,
  getCustomerByChatId,
  listCustomers,
  updateCustomer,
  type UpdateCustomerInput,
} from '../../db/queries-d1.js';

const updateSchema = z.object({
  site_url: z.string().url().optional(),
  email: z.string().email().optional(),
  plan: z.enum(['starter', 'pro', 'agency', 'founding']).optional(),
  status: z.enum(['pending', 'provisioning', 'active', 'suspended', 'cancelled']).optional(),
  gsc_property: z.string().optional(),
  ga4_property: z.string().optional(),
});

const app = new Hono();

// GET /api/customers
app.get('/', async (c) => {
  const db = c.env.DB;
  const status = c.req.query('status');
  const plan = c.req.query('plan');
  const platform = c.req.query('platform');

  const filters = {
    ...(status && { status: status as any }),
    ...(plan && { plan: plan as any }),
    ...(platform && { platform }),
  };

  const customers = await listCustomers(db, filters);
  return c.json({ customers });
});

// GET /api/customers/:id
app.get('/:id', async (c) => {
  const db = c.env.DB;
  const id = c.req.param('id');
  const customer = await getCustomerById(db, id);

  if (!customer) {
    return c.json({ error: 'Customer not found' }, 404);
  }

  return c.json({ customer });
});

// GET /api/customers/by-chat/:chatId
app.get('/by-chat/:chatId', async (c) => {
  const db = c.env.DB;
  const chatId = c.req.param('chatId');
  const customer = await getCustomerByChatId(db, chatId);

  if (!customer) {
    return c.json({ error: 'Customer not found' }, 404);
  }

  return c.json({ customer });
});

// PUT /api/customers/:id
app.put('/:id', zValidator('json', updateSchema), async (c) => {
  const db = c.env.DB;
  const id = c.req.param('id');
  const input = c.req.valid('json') as UpdateCustomerInput;

  const customer = await updateCustomer(db, id, input);
  return c.json({ customer });
});

export default app;
