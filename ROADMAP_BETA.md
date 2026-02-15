# QuantaClaw Core — Beta Launch Roadmap

**Goal:** Launch beta with 10-20 customers  
**Timeline:** 2 weeks (with fixes)  
**Architecture:** Keep separate from seomcp-saas

---

## Phase 0: Pre-Beta Fixes (COMPLETED ✅)

### Day 1: Documentation Cleanup ✅
- [x] Fix BYOK comment in `provision.ts:14`
- [x] Update README with actual architecture
- [x] Document BYOK flow clearly
- [x] Archive outdated specs (`provisioning-layer.md` v1)

### Day 2: Webhook Idempotency ✅
- [x] Create `processed_events` table
- [x] Add event deduplication logic
- [x] Test with LS webhook replay
- [x] Add idempotency functions

### Day 3: Data Reconciliation & Alerts ✅
- [x] Create reconciliation endpoint (`GET /api/admin/reconcile`)
- [x] Report mismatches (auto-fix with `?fix=true`)
- [x] Add admin alerts (`src/services/alerts.ts`)
- [x] Add Telegram notification service

**Status:** All Phase 0 tasks complete. 81 tests passing.

### Day 4: Testing & Hardening
- [ ] Run all 81 tests
- [ ] Add new tests for fixes
- [ ] Deploy to staging
- [ ] End-to-end validation

---

## Phase 1: Beta Launch (Week 1-2)

### Goal
- 10-20 beta customers
- Validate BYOK model
- Test Telegram UX flow
- Gather feedback

### Success Criteria
| Metric | Target |
|--------|--------|
| Onboarding completion | >70% |
| Agent uptime | >95% |
| Support tickets | <5/day |
| NPS score | >40 |

### Tasks
- [ ] Deploy to production
- [ ] Invite beta users
- [ ] Monitor error rates
- [ ] Daily standups
- [ ] Collect feedback

---

## Phase 2: Stabilization (Weeks 3-6)

### Goal
- Fix beta feedback
- Improve reliability
- Add monitoring

### Tasks
- [ ] Add health monitoring
- [ ] Implement cron staggering
- [ ] Add caching layer
- [ ] Improve error messages
- [ ] Add usage analytics
- [ ] Fix UX friction points

### Technical Debt
- [ ] Refactor proxy layer
- [ ] Add request tracing
- [ ] Improve test coverage
- [ ] Document API endpoints

---

## Phase 3: Scale Preparation (Weeks 7-10)

### Goal
- Ready for 100+ customers
- Extract core as service
- Multi-platform support

### Database
- [ ] Evaluate Postgres migration
- [ ] Add connection pooling
- [ ] Implement read replicas
- [ ] Migration plan

### Infrastructure
- [ ] Add load balancer
- [ ] Multi-region deploy
- [ ] CDN for static assets
- [ ] Monitoring stack (Grafana)

### API
- [ ] Public API documentation
- [ ] API versioning
- [ ] Rate limiting per platform
- [ ] Webhook improvements

---

## Phase 4: Feature Expansion (Weeks 11-14)

### New Features
- [ ] Sprites.dev support (cost optimization)
- [ ] Slack integration
- [ ] Email reports
- [ ] Custom audit schedules
- [ ] Team/organization support

### Platform
- [ ] White-label option
- [ ] Agency dashboard
- [ ] API for partners
- [ ] Zapier integration

---

## Phase 5: Enterprise (Months 4-6)

### Enterprise Features
- [ ] SOC 2 compliance
- [ ] SSO (SAML)
- [ ] Audit logs
- [ ] Custom contracts
- [ ] Dedicated support

### Scale
- [ ] 1000+ customers
- [ ] Sharded database
- [ ] Kubernetes deployment
- [ ] Auto-scaling

---

## Decision Log

| Date | Decision | Rationale |
|------|----------|-----------|
| 2026-02-15 | Keep separate from seomcp-saas | Already working, clean separation |
| 2026-02-15 | Commit to BYOK | 90% margins, customer pays LLM |
| 2026-02-15 | Hetzner for beta | Proven, predictable cost |
| 2026-02-15 | SQLite for beta | Simple, 81 tests passing |

---

## Risk Register

| Risk | Probability | Impact | Mitigation |
|------|-------------|--------|------------|
| SQLite bottleneck at 100 customers | Medium | High | Plan Postgres migration |
| Telegram UX friction | High | Medium | Research in-app bot creation |
| Webhook delivery issues | Low | High | Add idempotency + retry |
| Customer LLM costs too high | Medium | Medium | Document expected usage |
| Hetzner reliability issues | Low | High | Multi-region deploy |

---

## Key Metrics

### Technical
- Deploy success rate: >95%
- Agent uptime: >99%
- API response time: <500ms
- Error rate: <0.1%

### Business
- Customer acquisition cost: <$50
- Monthly churn: <10%
- Gross margin: >80%
- Net revenue retention: >100%

---

## Resources

### Team
- 1 backend engineer (you)
- 1 frontend (as needed)
- 1 DevOps (post-beta)

### Infrastructure
- Hetzner: $5/customer/month
- Monitoring: ~$50/month
- Staging: ~$20/month

---

## Checklist: Beta Ready

- [ ] All blocking issues fixed
- [ ] 81+ tests passing
- [ ] Staging deployed
- [ ] E2E flow tested
- [ ] Monitoring in place
- [ ] Runbook documented
- [ ] Support channel ready
- [ ] Beta users identified

---

*Roadmap version: 1.0*  
*Last updated: 2026-02-15*
