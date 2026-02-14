/**
 * Hetzner Cloud API client.
 *
 * Handles server lifecycle: create, get, delete, list.
 * Uses golden snapshot + user-data for zero-SSH provisioning.
 */

const HETZNER_API = "https://api.hetzner.cloud/v1";

// ─── Config ──────────────────────────────────────────────────────

const DEFAULTS = {
  serverType: "cpx11",
  location: "ash",
  sshKeyId: 107057789,
  snapshotId: parseInt(process.env["HETZNER_SNAPSHOT_ID"] ?? "358244415", 10),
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
  created: string;
}

export interface CreateServerInput {
  name: string;
  userData: string;
  serverType?: string;
  location?: string;
  snapshotId?: number;
  sshKeyId?: number;
}

export interface CreateServerResult {
  server: HetznerServer;
  rootPassword: string | null;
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
  };

  const res = await fetch(`${HETZNER_API}/servers`, {
    method: "POST",
    headers: headers(),
    body: JSON.stringify(body),
  });

  if (!res.ok) {
    const err = await res.json().catch(() => ({ error: { message: res.statusText } }));
    throw new Error(
      `Hetzner create failed (${res.status}): ${(err as any)?.error?.message ?? JSON.stringify(err)}`,
    );
  }

  const data = (await res.json()) as { server: HetznerServer; root_password: string | null };
  return { server: data.server, rootPassword: data.root_password };
}

/**
 * Get a server by ID.
 */
export async function getServer(serverId: number): Promise<HetznerServer | null> {
  const res = await fetch(`${HETZNER_API}/servers/${serverId}`, {
    headers: headers(),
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
  });

  if (!res.ok && res.status !== 404) {
    throw new Error(`Hetzner delete failed (${res.status})`);
  }
}

/**
 * List all servers (optionally filtered by label selector).
 */
export async function listServers(
  labelSelector?: string,
): Promise<HetznerServer[]> {
  let url = `${HETZNER_API}/servers?per_page=50`;
  if (labelSelector) {
    url += `&label_selector=${encodeURIComponent(labelSelector)}`;
  }

  const res = await fetch(url, { headers: headers() });
  if (!res.ok) {
    throw new Error(`Hetzner list failed (${res.status})`);
  }

  const data = (await res.json()) as { servers: HetznerServer[] };
  return data.servers;
}
