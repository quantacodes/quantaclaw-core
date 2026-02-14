#!/bin/bash
# Build Golden Snapshot v6 for SEO Agent SaaS
# 
# What v6 fixes over v5:
#   - OpenClaw config: added allowFrom: ["*"] for telegram open DMs
#   - OpenClaw config: removed invalid gateway.auth.mode: "none"
#   - Skills: symlink /root/workspace/skills → ~/.openclaw/skills so OpenClaw discovers them
#   - Clean: remove stale cloud-init logs, apt cache
#
# HOW TO USE:
#   1. Create a Hetzner server from snapshot v5 (ID: 358309854)
#   2. SCP this script: scp -i ~/.ssh/id_rsa_hetzner scripts/build-snapshot-v6.sh root@<IP>:/tmp/
#   3. SSH in: ssh -i ~/.ssh/id_rsa_hetzner root@<IP>
#   4. Run: bash /tmp/build-snapshot-v6.sh
#   5. Power off: poweroff
#   6. Create snapshot in Hetzner API
#   7. Update SNAPSHOT_ID in deploy.ts + hetzner.ts
#   8. Delete builder server + old snapshot

set -euo pipefail

echo "=== Building Golden Snapshot v6 ==="
echo "Started at $(date -u)"

WORKSPACE="/root/workspace"
OPENCLAW_DIR="/root/.openclaw"

# ── Fix 1: OpenClaw config ──────────────────────────────
# Rewrite the full config with all fixes
cat > "$OPENCLAW_DIR/openclaw.json" << 'CONFIG_EOF'
{
  "meta": {
    "lastTouchedVersion": "2026.2.4"
  },
  "auth": {
    "profiles": {
      "anthropic:tk": {
        "provider": "anthropic",
        "mode": "token"
      }
    }
  },
  "agents": {
    "defaults": {
      "model": {
        "primary": "anthropic/claude-sonnet-4-20250514",
        "fallbacks": []
      },
      "workspace": "/root/workspace",
      "userTimezone": "UTC",
      "thinkingDefault": "off",
      "heartbeat": {
        "every": "30m"
      },
      "maxConcurrent": 2,
      "subagents": {
        "maxConcurrent": 2,
        "model": "anthropic/claude-sonnet-4-20250514"
      }
    },
    "list": [
      {
        "id": "main",
        "default": true,
        "workspace": "/root/workspace"
      }
    ]
  },
  "channels": {
    "telegram": {
      "enabled": true,
      "dmPolicy": "open",
      "allowFrom": ["*"]
    }
  },
  "gateway": {
    "port": 18789,
    "mode": "local",
    "bind": "loopback"
  },
  "tools": {},
  "hooks": {
    "internal": {
      "enabled": true,
      "entries": {
        "boot-md": {
          "enabled": true
        }
      }
    }
  }
}
CONFIG_EOF
chmod 600 "$OPENCLAW_DIR/openclaw.json"
echo "[OK] OpenClaw config fixed (allowFrom, no auth.mode)"

# ── Fix 2: Skill discovery ──────────────────────────────
# OpenClaw discovers skills from ~/.openclaw/skills/ OR workspace skills/ dir
# Symlink workspace skills into ~/.openclaw/skills/ so both paths work
mkdir -p "$OPENCLAW_DIR/skills"
if [ -d "$WORKSPACE/skills/seo-tools" ]; then
  ln -sf "$WORKSPACE/skills/seo-tools" "$OPENCLAW_DIR/skills/seo-tools"
  echo "[OK] Symlinked seo-tools skill to ~/.openclaw/skills/"
else
  echo "[WARN] No seo-tools skill found in workspace"
fi

# ── Fix 3: Verify workspace files exist ─────────────────
echo ""
echo "Checking workspace files..."
for f in SOUL.md AGENTS.md TOOLS.md HEARTBEAT.md; do
  if [ -f "$WORKSPACE/$f" ]; then
    echo "  [OK] $f ($(wc -c < "$WORKSPACE/$f") bytes)"
  else
    echo "  [MISSING] $f"
  fi
done

if [ -f "$WORKSPACE/skills/seo-tools/SKILL.md" ]; then
  echo "  [OK] skills/seo-tools/SKILL.md ($(wc -c < "$WORKSPACE/skills/seo-tools/SKILL.md") bytes)"
else
  echo "  [MISSING] skills/seo-tools/SKILL.md"
fi

if [ -d "$WORKSPACE/data" ]; then
  echo "  [OK] data/ directory exists"
else
  mkdir -p "$WORKSPACE/data/reports"
  echo "  [CREATED] data/reports/ directory"
fi

# ── Fix 4: Validate config ──────────────────────────────
echo ""
echo "Validating OpenClaw config..."
if command -v openclaw &>/dev/null; then
  openclaw doctor --non-interactive 2>&1 | head -20 || true
else
  echo "[WARN] openclaw CLI not found, skipping validation"
fi

# ── Clean up for snapshot ────────────────────────────────
echo ""
echo "Cleaning up for snapshot..."
apt-get clean -y 2>/dev/null || true
rm -rf /tmp/* /var/tmp/*
rm -rf /var/log/*.gz /var/log/*.old /var/log/*.1
rm -f /var/log/cloud-init-output.log
rm -rf /root/.bash_history
# Remove any leftover cloud-init state so it runs fresh on new servers
rm -rf /var/lib/cloud/instances/*
echo "[OK] Cleaned"

echo ""
echo "=== Snapshot v6 prep complete ==="
echo ""
echo "Files on disk:"
ls -la "$WORKSPACE/"
echo ""
ls -la "$OPENCLAW_DIR/skills/" 2>/dev/null || echo "No skills symlinks"
echo ""
echo "Config:"
cat "$OPENCLAW_DIR/openclaw.json" | python3 -m json.tool 2>/dev/null || cat "$OPENCLAW_DIR/openclaw.json"
echo ""
echo "NEXT STEPS:"
echo "  1. Verify everything looks good above"
echo "  2. poweroff"
echo "  3. Create snapshot via Hetzner API"
echo "  4. Update snapshot ID in deploy.ts + hetzner.ts"
echo "  5. Delete this builder server + old v5 snapshot"
