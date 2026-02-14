# Deploy Learnings — 2026-02-14

## Incident: Bot deployed but not responding to Telegram messages

### Root Cause
After initial deploy, I manually added `session.dmScope: "per-channel-peer"` by rewriting
`openclaw.json` and running `systemctl --user restart openclaw-gateway`. This caused:

1. **Crash-loop**: Gateway was mid-response to a Telegram message when SIGTERM hit. The agent
   run was killed, leaving orphaned session state.
2. **Message loss**: Messages sent during the ~30s crash-loop window were consumed by Telegram
   long-polling but the agent runs were killed before responding.
3. **3 restarts in 20 seconds**: Each restart picked up queued messages, started processing,
   then got killed by the next restart.

### Fixes Applied

#### 1. dmScope in initial config (not post-deploy)
**Before**: Config written without `session` block → manual fix → restart → crash  
**After**: `session.dmScope: "per-channel-peer"` included in the initial `openclaw.json` template

#### 2. Never restart while agent is processing
The gateway should ONLY be restarted when:
- No active agent runs (check `openclaw status` for active sessions)
- Using `SIGUSR1` for config hot-reload (graceful, doesn't kill runs)
- During maintenance windows

#### 3. Bot verification step added
**Before**: Script checked `openclaw status | grep "Telegram.*OK"` (channel connected)  
**After**: Also calls `getMe` Telegram API + checks `getWebhookInfo` pending_update_count

#### 4. SSH timeout increased
Hetzner snapshot boots can take 60-90s. Increased SSH wait timeout and `ConnectTimeout=10`.

#### 5. Logs command fixed
**Before**: `openclaw logs --follow` (can trigger unexpected behavior via SSH)  
**After**: `journalctl --user -u openclaw-gateway -f` (standard systemd log following)

### Rules for Future Deploys
1. **Write complete config BEFORE first gateway start** — never patch after
2. **One start, zero restarts** — get it right the first time
3. **If config change needed**: use `openclaw gateway restart` (not systemctl directly) or
   better yet `SIGUSR1` for hot-reload
4. **Verify with Telegram API** — `getMe` + `getWebhookInfo` after deploy
5. **Don't SSH into the box unnecessarily** — every SSH command risks interfering
6. **Golden snapshot should have NO gateway service** — clean install every time
