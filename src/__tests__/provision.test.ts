/**
 * Provisioning Tests
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { provisionCustomer } from '../provisioning/provision.js';
import * as queries from '../db/queries-d1.js';

vi.mock('../db/queries-d1.js');
vi.mock('../provisioning/hetzner.js');

import { deployToHetzner } from '../provisioning/hetzner.js';

describe('provisionCustomer', () => {
  const mockDb = {} as any;
  
  beforeEach(() => vi.clearAllMocks());

  it('should provision VPS with customer credentials', async () => {
    vi.mocked(queries.getCustomerById).mockResolvedValue(null);
    vi.mocked(queries.createCustomer).mockResolvedValue({ id: 'cust-new' } as any);
    vi.mocked(deployToHetzner).mockResolvedValue({
      success: true, serverId: 12345, ipv4: '1.2.3.4',
    } as any);

    const result = await provisionCustomer(
      mockDb,
      {
        plan: 'growth',
        anthropicApiKey: 'sk-ant-test',
        telegramBotToken: '123456:ABC-DEF',
        model: 'anthropic/claude-sonnet-4-20250514',
      },
      { hetznerApiToken: 'token', hetznerSnapshotId: 'snap-123' }
    );

    expect(result.status).toBe('active');
    expect(result.serverId).toBe(12345);
    expect(deployToHetzner).toHaveBeenCalledWith(
      mockDb,
      expect.objectContaining({
        plan: 'growth',
        anthropicApiKey: 'sk-ant-test',
        telegramBotToken: '123456:ABC-DEF',
        model: 'anthropic/claude-sonnet-4-20250514',
      }),
      expect.any(Object)
    );
  });

  it('should reject invalid model format', async () => {
    await expect(
      provisionCustomer(
        mockDb,
        {
          plan: 'growth',
          anthropicApiKey: 'sk-test',
          telegramBotToken: '123:ABC',
          model: 'claude-3-opus',  // Wrong format
        },
        { hetznerApiToken: 'token', hetznerSnapshotId: 'snap' }
      )
    ).rejects.toThrow('Invalid model');
  });

  it('should skip if customer already exists', async () => {
    vi.mocked(queries.getCustomerById).mockResolvedValue({
      id: 'cust-existing',
      agent_id: 'agent-123',
      status: 'active',
    } as any);

    const result = await provisionCustomer(
      mockDb,
      {
        customerId: 'cust-existing',
        plan: 'pro',
        anthropicApiKey: 'sk-test',
        telegramBotToken: '123:ABC',
      },
      { hetznerApiToken: 'token', hetznerSnapshotId: 'snap' }
    );

    expect(result.customerId).toBe('cust-existing');
    expect(result.agentId).toBe('agent-123');
    expect(deployToHetzner).not.toHaveBeenCalled();
  });
});
