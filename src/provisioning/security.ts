/**
 * Security utilities for API key handling.
 *
 * Addresses Barnacle must-fix #2:
 * - Sanitize API keys from logs
 * - Redact keys from session transcripts
 * - Set proper file permissions on credential files
 */

import { chmodSync, existsSync } from "fs";

// ─── Key Validation ──────────────────────────────────────────────

/** Regex patterns for supported API key formats */
const KEY_PATTERNS: Record<string, RegExp> = {
  anthropic: /^sk-ant-[A-Za-z0-9_-]{20,}$/,
  openai: /^sk-[A-Za-z0-9_-]{20,}$/,
  google: /^AIza[A-Za-z0-9_-]{30,}$/,
};

/**
 * Validate that an API key matches expected format for a provider.
 * Does NOT verify the key is actually valid (use validateKeyWithProvider for that).
 */
export function isValidKeyFormat(
  provider: string,
  key: string,
): boolean {
  const pattern = KEY_PATTERNS[provider];
  if (!pattern) return false;
  return pattern.test(key);
}

// ─── Key Redaction ───────────────────────────────────────────────

/**
 * Regex patterns for redacting API keys from arbitrary text.
 * Matches all supported provider key formats.
 */
const REDACT_PATTERNS = [
  /sk-ant-[A-Za-z0-9_-]{20,}/g,           // Anthropic
  /sk-[A-Za-z0-9_-]{20,}/g,                // OpenAI (must come after Anthropic check)
  /AIza[A-Za-z0-9_-]{30,}/g,               // Google
  /\b\d{8,15}:[A-Za-z0-9_-]{30,50}\b/g,   // Telegram bot tokens
];

/**
 * Redact all API keys from a string.
 * Replaces keys with "[REDACTED]".
 *
 * Use this on:
 * - Log output
 * - Session transcripts
 * - Error messages
 * - Any string that might contain customer keys
 */
export function redactApiKeys(text: string): string {
  let redacted = text;
  for (const pattern of REDACT_PATTERNS) {
    // Reset lastIndex for global regexes
    pattern.lastIndex = 0;
    redacted = redacted.replace(pattern, "[REDACTED]");
  }
  return redacted;
}

/**
 * Mask an API key for display purposes.
 * Shows first 8 chars and last 4 chars with dots in between.
 *
 * "sk-ant-api03-abc...xyz" → "sk-ant-a...wxyz"
 */
export function maskApiKey(key: string): string {
  if (key.length <= 12) return "****";
  return `${key.slice(0, 8)}...${key.slice(-4)}`;
}

// ─── File Permissions ────────────────────────────────────────────

/**
 * Set restrictive file permissions (chmod 600) on credential files.
 * Owner read/write only — no group or world access.
 *
 * @param filePath - Path to the credential file
 * @throws If file doesn't exist or permissions can't be set
 */
export function secureFilePermissions(filePath: string): void {
  if (!existsSync(filePath)) {
    throw new Error(`Cannot set permissions: file not found: ${filePath}`);
  }
  // 0o600 = owner read+write, no group, no other
  chmodSync(filePath, 0o600);
}

// ─── Safe Logging ────────────────────────────────────────────────

/**
 * Create a safe logger that automatically redacts API keys from all output.
 */
export const safeLog = {
  info: (...args: unknown[]) => {
    const msg = args.map((a) => redactApiKeys(String(a))).join(" ");
    console.log(`[INFO]`, msg);
  },
  warn: (...args: unknown[]) => {
    const msg = args.map((a) => redactApiKeys(String(a))).join(" ");
    console.warn(`[WARN]`, msg);
  },
  error: (...args: unknown[]) => {
    const msg = args.map((a) => redactApiKeys(String(a))).join(" ");
    console.error(`[ERROR]`, msg);
  },
};
