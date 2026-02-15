/**
 * Hetzner VPS Deployment
 */

import type { D1Database } from '@cloudflare/workers-types';
import {
  insertDeployment,
  updateDeploymentState,
  getDeploymentById,
} from '../db/queries-d1.js';

export interface DeployInput {
  agentId: string;
  plan: string;
  platform: string;
  anthropicApiKey: string;
  telegramBotToken: string;
  model?: string;
}

export interface DeployContext {
  hetznerApiToken: string;
  hetznerSnapshotId: string;
  sshKeyId?: string;
}

export interface DeployResult {
  success: boolean;
  deploymentId: string;
  serverId: number;
  serverName: string;
  state: string;
  ipv4?: string;
  error?: string;
}

const SERVER_TYPES: Record<string, string> = {
  'growth': 'cx21',
  'pro': 'cx31',
  'agency': 'cx41',
  'enterprise': 'cx51',
};

const DEFAULT_MODEL = 'anthropic/claude-sonnet-4-20250514';

export function getServerTypeForPlan(plan: string): string {
  return SERVER_TYPES[plan.toLowerCase()] || 'cx21';
}

export async function deployToHetzner(
  db: D1Database,
  input: DeployInput,
  ctx: DeployContext
): Promise<DeployResult> {
  const { hetznerApiToken, hetznerSnapshotId, sshKeyId } = ctx;
  
  if (!hetznerSnapshotId) {
    throw new Error('HETZNER_SNAPSHOT_ID not configured');
  }
  
  const model = input.model || DEFAULT_MODEL;
  const deploymentId = `dep-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
  const serverType = getServerTypeForPlan(input.plan);
  const serverName = input.agentId.slice(0, 30);

  console.log(`[${deploymentId}] Deploy ${input.agentId}: ${input.plan} -> ${serverType}`);

  try {
    const userData = generateCloudInit(input, model);

    const requestBody: any = {
      name: serverName,
      server_type: serverType,
      image: hetznerSnapshotId,
      location: 'nbg1',
      user_data: userData,
      labels: {
        managed_by: 'quantaclaw',
        agent_id: input.agentId,
        plan: input.plan,
        model: model.replace(/[^a-z0-9-]/g, '-'),
      },
    };

    if (sshKeyId) requestBody.ssh_keys = [sshKeyId];

    const createRes = await fetch('https://api.hetzner.cloud/v1/servers', {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${hetznerApiToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(requestBody),
    });

    if (!createRes.ok) {
      throw new Error(`Create failed: ${await createRes.text()}`);
    }

    const createData = await createRes.json();
    const serverId = createData.server.id;
    const ipv4 = createData.server.public_net.ipv4?.ip;

    await insertDeployment(db, {
      id: deploymentId,
      serverId,
      serverName,
      state: 'creating',
      timeoutAt: new Date(Date.now() + 10 * 60 * 1000).toISOString(),
      botName: input.agentId,
      siteUrl: '',
      platform: input.platform,
    });

    await waitForServer(serverId, hetznerApiToken, deploymentId);
    await updateDeploymentState(db, deploymentId, 'active');

    return { success: true, deploymentId, serverId, serverName, state: 'active', ipv4 };

  } catch (err: any) {
    return { success: false, deploymentId, serverId: 0, serverName, state: 'failed', error: err.message };
  }
}

function generateCloudInit(input: DeployInput, model: string): string {
  return `#cloud-config
write_files:
  - path: /etc/quantaclaw/agent.env
    content: |
      AGENT_ID=${input.agentId}
      ANTHROPIC_API_KEY=${input.anthropicApiKey}
      TELEGRAM_BOT_TOKEN=${input.telegramBotToken}
      PLAN=${input.plan}
      MODEL=${model}
    permissions: '0600'

runcmd:
  - systemctl enable quantaclaw-agent
  - systemctl start quantaclaw-agent
  - sleep 5
  - curl -f http://localhost:3000/health || true
`;
}

async function waitForServer(serverId: number, apiToken: string, deploymentId: string) {
  for (let i = 0; i < 30; i++) {
    const res = await fetch(`https://api.hetzner.cloud/v1/servers/${serverId}`, {
      headers: { 'Authorization': `Bearer ${apiToken}` },
    });
    if (!res.ok) throw new Error('Status check failed');
    
    const data = await res.json();
    if (data.server.status === 'running') return;
    if (data.server.status === 'off') throw new Error('Server failed');
    
    await new Promise(r => setTimeout(r, 10000));
  }
  throw new Error('Timeout');
}

export async function deleteServer(db: D1Database, deploymentId: string, apiToken: string) {
  const deployment = await getDeploymentById(db, deploymentId);
  if (!deployment) throw new Error('Deployment not found');

  await fetch(`https://api.hetzner.cloud/v1/servers/${deployment.server_id}`, {
    method: 'DELETE',
    headers: { 'Authorization': `Bearer ${apiToken}` },
  });

  await updateDeploymentState(db, deploymentId, 'deleted');
  return true;
}
