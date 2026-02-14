/**
 * Hetzner Cloud API client.
 *
 * Handles server lifecycle: create, get, delete, list.
 * Uses golden snapshot + user-data for zero-SSH provisioning.
 */

const HETZNER_API = "https://api.hetzner.cloud/v1";
const API_TIMEOUT_MS = 30_000;

// ─── Config ──────────────────────────────────────────────────────

const DEFAULTS = {
  serverType: process.env["HETZNER_SERVER_TYPE"] ?? "cpx11",
  location: process.env["HETZNER_LOCATION"] ?? "ash",
  sshKeyId: parseInt(process.env["HETZNER_SSH_KEY_ID"] ?? "107057789", 10),
  snapshotId: parseInt(process.env["HETZNER_SNAPSHOT_ID"] ?? "358340977", 10),
} as const;

function getToken(): string {
  const token = process.env["HETZNER_API_TOKEN"];
  if (!token) throw new Error("HETZNER_API_TOKEN not set");
  return token;
}

function headers(): Record<string, string> {
  return {
    Authorization: `Bearer ${getToken()}`,
    "Content-Type": "application/json",
  };
}

// ─── Types ───────────────────────────────────────────────────────

export interface HetznerServer {
  id: number;
  name: string;
  status: string;
  public_net: {
    ipv4: { ip: string };
    ipv6: { ip: string };
  };
  server_type: { name: string; description: string };
  datacenter: { name: string; location: { name: string; city: string } };
  image: { id: number; name: string } | null;
  labels: Record<string, string>;
  created: string;
}

export interface CreateServerInput {
  name: string;
  userData: string;
  serverType?: string;
  location?: string;
  snapshotId?: number;
  sshKeyId?: number;
  labels?: Record<string, string>;
}

export interface CreateServerResult {
  server: HetznerServer;
}

// ─── API Methods ─────────────────────────────────────────────────

/**
 * Create a server from golden snapshot with user-data injection.
 */
export async function createServer(
  input: CreateServerInput,
): Promise<CreateServerResult> {
  const body = {
    name: input.name,
    server_type: input.serverType ?? DEFAULTS.serverType,
    image: input.snapshotId ?? DEFAULTS.snapshotId,
    location: input.location ?? DEFAULTS.location,
    ssh_keys: [input.sshKeyId ?? DEFAULTS.sshKeyId],
    start_after_create: true,
    user_data: input.userData,
    labels: input.labels ?? {
      "managed-by": "seo-agent-saas",
      "bot-name": input.name,
    },
  };

  const res = await fetch(`${HETZNER_API}/servers`, {
    method: "POST",
    headers: headers(),
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(API_TIMEOUT_MS),
  });

  if (!res.ok) {
    const err = await res.json().catch(() => ({ error: { message: res.statusText } }));
    throw new Error(
      `Hetzner create failed (${res.status}): ${(err as any)?.error?.message ?? JSON.stringify(err)}`,
    );
  }

  const data = (await res.json()) as { server: HetznerServer; root_password: unknown };
  // Intentionally discard root_password — we use SSH keys only
  return { server: data.server };
}

/**
 * Get a server by ID.
 */
export async function getServer(serverId: number): Promise<HetznerServer | null> {
  const res = await fetch(`${HETZNER_API}/servers/${serverId}`, {
    headers: headers(),
    signal: AbortSignal.timeout(API_TIMEOUT_MS),
  });

  if (res.status === 404) return null;
  if (!res.ok) {
    throw new Error(`Hetzner get server failed (${res.status})`);
  }

  const data = (await res.json()) as { server: HetznerServer };
  return data.server;
}

/**
 * Find a server by name. Returns null if not found.
 */
export async function findServerByName(name: string): Promise<HetznerServer | null> {
  const res = await fetch(`${HETZNER_API}/servers?name=${encodeURIComponent(name)}`, {
    headers: headers(),
    signal: AbortSignal.timeout(API_TIMEOUT_MS),
  });

  if (!res.ok) {
    throw new Error(`Hetzner list servers failed (${res.status})`);
  }

  const data = (await res.json()) as { servers: HetznerServer[] };
  return data.servers[0] ?? null;
}

/**
 * Delete a server by ID.
 */
export async function deleteServer(serverId: number): Promise<void> {
  const res = await fetch(`${HETZNER_API}/servers/${serverId}`, {
    method: "DELETE",
    headers: headers(),
    signal: AbortSignal.timeout(API_TIMEOUT_MS),
  });

  if (!res.ok && res.status !== 404) {
    throw new Error(`Hetzner delete failed (${res.status})`);
  }
}

/**
 * List all servers with pagination (handles >50 servers).
 * Optionally filtered by label selector.
 */
export async function listServers(
  labelSelector?: string,
): Promise<HetznerServer[]> {
  const all: HetznerServer[] = [];
  let page = 1;

  while (true) {
    let url = `${HETZNER_API}/servers?per_page=50&page=${page}`;
    if (labelSelector) {
      url += `&label_selector=${encodeURIComponent(labelSelector)}`;
    }

    const res = await fetch(url, {
      headers: headers(),
      signal: AbortSignal.timeout(API_TIMEOUT_MS),
    });
    if (!res.ok) {
      throw new Error(`Hetzner list failed (${res.status})`);
    }

    const data = (await res.json()) as {
      servers: HetznerServer[];
      meta: { pagination: { next_page: number | null } };
    };
    all.push(...data.servers);

    if (!data.meta.pagination.next_page) break;
    page = data.meta.pagination.next_page;
  }

  return all;
}

/** Max servers allowed (safety cap to prevent runaway billing) */
const MAX_SERVERS = parseInt(process.env["HETZNER_MAX_SERVERS"] ?? "50", 10);

/**
 * Check if we're at the server limit.
 */
export async function checkServerLimit(): Promise<{ ok: boolean; count: number; max: number }> {
  const servers = await listServers("managed-by=seo-agent-saas");
  return { ok: servers.length < MAX_SERVERS, count: servers.length, max: MAX_SERVERS };
}
