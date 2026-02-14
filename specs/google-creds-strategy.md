# Google Credentials Strategy — SEO Agent SaaS

**Decision Date:** 2026-02-14
**Decided by:** Saurabh

## Strategy: Upload First, OAuth Later

### Phase 1 (MVP — Now)
**Service Account JSON upload on seomcp.dev dashboard**
- Customer creates GCP service account + adds as viewer in GSC
- Uploads JSON file on dashboard (HTTPS, encrypted at rest)
- Agent calls `api.seomcp.dev/mcp` → API pipes creds to Rust binary
- No Google OAuth verification needed
- No user limit

### Phase 2 (After Google Verification)
**Add OAuth as primary option, keep upload as fallback**
- "Connect with Google" button (OAuth, one click)
- Upload still available for advanced users / agencies
- Both methods → same encrypted storage → same API path

### Why Upload First
- Google OAuth verification takes weeks
- Max 100 test users until verified
- Upload has no user limit
- Target audience (SEO professionals) likely have GCP access
- We provide step-by-step guide for creating service accounts

### Security (Barnacle Approved Approach)
- ✅ HTTPS transfer (dashboard upload)
- ✅ Encrypted at rest in seomcp.dev DB
- ✅ Never touches Telegram or third-party storage
- ✅ Centralized — can revoke/rotate from dashboard
- ❌ REJECTED: Telegram file upload (not E2E encrypted, files persist on TG servers)

### UX: Dashboard Upload Flow
1. Customer goes to seomcp.dev/dashboard → Google Account tab
2. "Upload Service Account JSON" dropzone
3. We validate: correct format, `type: "service_account"`, required fields
4. Test connection: try GSC API call with the creds
5. ✅ "Connected! Your agent can now access GSC/GA4."

### What Agent Does
- Agent calls `api.seomcp.dev/mcp` with its service API key
- seomcp.dev looks up customer's Google creds (from upload or OAuth)
- Pipes to seo-mcp Rust binary via stdin
- Results back to agent
- Agent doesn't know or care how creds were obtained

### Implementation Needed
1. Dashboard: file upload UI component on Google Account tab
2. Backend: `POST /dashboard/api/google/upload` endpoint
3. Validation: JSON schema check + test GSC API call
4. Storage: encrypt JSON, store in `googleTokens` table (or new `googleServiceAccounts` table)
5. seo-mcp integration: support service account JSON alongside OAuth tokens
