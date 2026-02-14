# Barnacle 🪸 Google Credentials Architecture Review

**Review Date:** 2026-02-14  
**Reviewer:** Barnacle (Architecture)  
**Subject:** Google Credentials Strategy for SEO Agent SaaS

## 🏗️ VERDICT: APPROVE WITH CHANGES

The phased approach is sound, but needs architectural improvements for security and maintainability.

## 📋 Review Findings

### 1. **Phased Approach: ✅ SOLID**
- Upload-first strategy bypasses Google verification bottleneck
- Target audience (SEO pros) likely have GCP access
- OAuth fallback after verification maintains UX excellence
- **Approve:** Pragmatic MVP approach

### 2. **Database Schema: ⚠️ NEEDS NEW TABLE**
Current schema has no `googleTokens` table. **Recommendation:**

```sql
-- New table for Google credentials (both OAuth + service accounts)
CREATE TABLE IF NOT EXISTS google_credentials (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  customer_id TEXT NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  credential_type TEXT NOT NULL CHECK (credential_type IN ('oauth', 'service_account')),
  
  -- Encrypted JSON blob (OAuth tokens OR service account JSON)
  encrypted_data TEXT NOT NULL,
  encryption_key_id TEXT NOT NULL,  -- Key versioning for rotation
  
  -- Metadata
  email TEXT,                       -- Service account email or OAuth user email
  scopes TEXT,                      -- JSON array of granted scopes
  gsc_properties TEXT,              -- JSON array of verified GSC properties
  
  -- Status
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'expired', 'revoked', 'error')),
  last_validated_at TEXT,
  error_message TEXT,
  
  -- Timestamps
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  expires_at TEXT,                  -- For OAuth tokens
  
  UNIQUE(customer_id, credential_type)
);

CREATE INDEX IF NOT EXISTS idx_google_creds_customer ON google_credentials(customer_id);
CREATE INDEX IF NOT EXISTS idx_google_creds_status ON google_credentials(status);
```

**Why separate table:** Different lifecycle, encryption needs, and validation logic vs OAuth tokens.

### 3. **Security: 🔒 STRONG BUT NEEDS ENCRYPTION LAYER**

✅ **Good:**
- HTTPS transfer
- Rejected Telegram upload (security conscious)
- Centralized revocation capability

⚠️ **Missing:**
- **Encryption at rest specification** (which algorithm? key management?)
- **Key rotation strategy** (quarterly? on-demand?)
- **Audit logging** for credential access

**Recommendation:** Use `libsodium` or similar with XChaCha20-Poly1305:
```typescript
// Encrypt before DB storage
const encryptedCreds = await encrypt(JSON.stringify(serviceAccountJson), masterKey);
```

### 4. **Validation Checklist: 📝 COMPREHENSIVE NEEDED**

Current spec mentions "correct format" but needs specifics:

```typescript
interface ValidationChecklist {
  structure: {
    type: "service_account" // REQUIRED
    project_id: string      // REQUIRED
    private_key_id: string  // REQUIRED
    private_key: string     // REQUIRED (PEM format)
    client_email: string    // REQUIRED (service account email)
    client_id: string       // REQUIRED
    auth_uri: string        // Must be Google OAuth2
    token_uri: string       // Must be Google token endpoint
  }
  
  security: {
    privateKeyFormat: "PEM" // Validate RSA private key format
    emailDomain: "@*.iam.gserviceaccount.com" // Service account pattern
    uriValidation: "https://accounts.google.com/*" // Prevent URL spoofing
  }
  
  functional: {
    gscApiTest: boolean     // Live API call to GSC
    propertyAccess: string[] // Which properties can be accessed
    scopeValidation: string[] // Required: https://www.googleapis.com/auth/webmasters.readonly
  }
}
```

### 5. **GSC Access Error Handling: ⚠️ CRITICAL MISSING**

**Problem:** If service account lacks GSC property access, customer gets cryptic errors.

**Solution:** Multi-tier validation:
```typescript
// 1. Upload → Structure validation
// 2. Test API call → Connection validation  
// 3. Property enumeration → Access validation
// 4. Clear error messages with remediation steps
```

**UX Flow:**
```
❌ "Service account lacks access to seomcp.dev in Google Search Console"
💡 "Fix: Add serviceacc@project.iam.gserviceaccount.com as 'Full' user in GSC"
🔗 [Direct link to GSC users page]
```

### 6. **Compliance: ⚖️ LOW RISK**
- Service accounts != user data (no GDPR personal data)
- Customer-controlled keys (they can revoke anytime)
- **Add:** Privacy policy update mentioning Google credential storage
- **Add:** Terms clarifying we store encrypted service account keys

### 7. **Edge Cases: 🚨 MULTIPLE GAPS**

| Edge Case | Current Handling | Recommendation |
|-----------|------------------|----------------|
| Expired keys | ❌ None | Periodic validation cron + email alerts |
| Revoked accounts | ❌ None | API error detection + customer notification |
| Multiple sites | ❌ Undefined | Support multiple properties per customer |
| Key rotation | ❌ None | Upload new JSON → seamless swap |
| JSON size limit | ❌ None | 10KB limit (typical service account ~4KB) |

### 8. **Agent→API→Binary Architecture: ✅ CLEAN**

**Current flow is solid:**
```
Agent → api.seomcp.dev/mcp (service API key)
       ↓
   Look up customer Google creds (encrypted)
       ↓  
   Decrypt & pipe to seo-mcp binary (stdin)
       ↓
   Return GSC data to agent
```

**Enhancement:** Add caching layer for repeated calls within same session.

## 🔧 Implementation Priority

**Phase 1 (MVP):**
1. ✅ Create `google_credentials` table
2. ✅ Add encryption layer with key versioning
3. ✅ Build comprehensive validation pipeline
4. ✅ Add GSC property enumeration + clear error messages

**Phase 2 (Hardening):**
1. ✅ Add periodic credential validation cron
2. ✅ Build credential rotation UI
3. ✅ Add audit logging for all credential access
4. ✅ Multiple properties per customer support

**Phase 3 (OAuth Integration):**
1. ✅ Same table, different `credential_type`
2. ✅ Unified API endpoint serving both auth methods
3. ✅ Migration path from upload to OAuth

## 🎯 Final Recommendation

**APPROVE** the strategy with architectural improvements above. The upload-first approach is pragmatic and the security considerations are sound with proper encryption implementation.

**Critical Path:** Database schema + encryption layer + validation pipeline.
**Timeline:** 3-4 days for Phase 1 implementation.
**Risk:** Low, assuming proper encryption key management.

---
*Review by Barnacle 🪸 — Architecture & Security*  
*"Strong foundations prevent structural collapse"*