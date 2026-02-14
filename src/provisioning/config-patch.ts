/**
 * OpenClaw Gateway config.patch RPC wrapper.
 *
 * Communicates with the local gateway to apply config changes
 * and trigger a controlled restart (SIGUSR1).
 */

const GATEWAY_URL =
  process.env["OPENCLAW_GATEWAY_URL"] ?? "http://localhost:18789";
const GATEWAY_TOKEN = process.env["OPENCLAW_GATEWAY_TOKEN"] ?? "";

interface ConfigGetResponse {
  hash: string;
  config: Record<string, unknown>;
}

interface ConfigPatchResponse {
  ok: boolean;
  hash?: string;
  error?: string;
}

/**
 * Get current config hash from the gateway.
 * The hash is needed for optimistic concurrency on config.patch.
 */
export async function getConfigHash(): Promise<string> {
  const response = await fetch(`${GATEWAY_URL}/api/gateway/config.get`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${GATEWAY_TOKEN}`,
    },
    body: JSON.stringify({}),
  });

  if (!response.ok) {
    throw new Error(
      `Gateway config.get failed: ${response.status} ${response.statusText}`,
    );
  }

  const data = (await response.json()) as ConfigGetResponse;
  return data.hash;
}

/**
 * Apply a config patch to the gateway.
 *
 * Uses JSON merge-patch semantics:
 * - Objects merge recursively
 * - null deletes a key
 * - Arrays replace entirely
 *
 * An empty patch ({}) forces a re-read of $include files and restart.
 *
 * @param patch - Partial config to merge (or {} for include reload)
 * @param baseHash - Hash from config.get for optimistic concurrency
 * @param restartDelayMs - Delay before SIGUSR1 restart (default 1000ms)
 */
export async function applyConfigPatch(
  patch: Record<string, unknown> = {},
  baseHash?: string,
  restartDelayMs = 1000,
): Promise<ConfigPatchResponse> {
  // Get current hash if not provided
  const hash = baseHash ?? (await getConfigHash());

  const response = await fetch(`${GATEWAY_URL}/api/gateway/config.patch`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${GATEWAY_TOKEN}`,
    },
    body: JSON.stringify({
      raw: JSON.stringify(patch),
      baseHash: hash,
      restartDelayMs,
    }),
  });

  if (!response.ok) {
    const text = await response.text();
    throw new Error(`Gateway config.patch failed: ${response.status} — ${text}`);
  }

  return (await response.json()) as ConfigPatchResponse;
}

/**
 * Trigger a gateway reload by sending an empty config patch.
 * This forces re-reading of $include files (agents.json5, bindings.json5).
 */
export async function triggerGatewayReload(
  restartDelayMs = 1000,
): Promise<void> {
  await applyConfigPatch({}, undefined, restartDelayMs);
}

/**
 * Wait for the gateway to come back after a restart.
 * Polls the health endpoint until it responds or times out.
 */
export async function waitForGateway(
  timeoutMs = 10000,
  pollIntervalMs = 500,
): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;

  while (Date.now() < deadline) {
    try {
      const response = await fetch(`${GATEWAY_URL}/api/gateway/status`, {
        headers: {
          Authorization: `Bearer ${GATEWAY_TOKEN}`,
        },
        signal: AbortSignal.timeout(2000),
      });
      if (response.ok) return true;
    } catch {
      // Gateway not ready yet, keep polling
    }
    await new Promise((resolve) => setTimeout(resolve, pollIntervalMs));
  }

  return false;
}
