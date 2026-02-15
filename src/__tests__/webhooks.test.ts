/**
 * Paddle Webhook Tests
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { handlePaddleWebhook } from '../api/webhooks/paddle.js';
import * as queries from '../db/queries-d1.js';

vi.mock('../db/queries-d1.js');
vi.mock('../provisioning/provision.js');
vi.mock('../provisioning/hetzner.js');
vi.mock('../services/alerts.js');

import { provisionCustomer } from '../provisioning/provision.js';

describe('handlePaddleWebhook', () => {
  const mockDb = {} as any;
  const ctx = {
    db: mockDb,
    hetznerApiToken: 'token',
    hetznerSnapshotId: 'snap-123',
  };

  beforeEach(() => vi.clearAllMocks());

  it('should provision on subscription.created', async () => {
    vi.mocked(queries.isEventProcessed).mockResolvedValue(false);
    vi.mocked(queries.getCustomerByLsCustomerId).mockResolvedValue(null);
    vi.mocked(provisionCustomer).mockResolvedValue({
      customerId: 'cust-new',
      agentId: 'agent-new',
      serverId: 12345,
      ipv4: '1.2.3.4',
      status: 'active',
      model: 'anthropic/claude-sonnet-4-20250514',
    });

    const result = await handlePaddleWebhook(
      {
        event_id: 'evt-1',
        event_type: 'subscription.created',
        occurred_at: '2024-01-01T00:00:00Z',
        data: {
          id: 'sub-1',
          customer_id: 'paddle-1',
          items: [{ price: { name: 'Pro Plan' } }],
          custom_data: {
            anthropic_api_key: 'sk-ant-test',
            telegram_bot_token: '123:ABC',
            model: 'anthropic/claude-sonnet-4-20250514',
          },
        } as any,
      },
      '', '{}', ctx
    );

    expect(result.action).toBe('provisioned');
    expect(provisionCustomer).toHaveBeenCalledWith(
      mockDb,
      expect.objectContaining({
        anthropicApiKey: 'sk-ant-test',
        telegramBotToken: '123:ABC',
      }),
      expect.any(Object)
    );
  });
});
