# Micro VM Research for SEO Agent as a Service

**Research Date:** 2026-02-14  
**Researcher:** Kelp (Research Subagent)  
**Status:** Complete  

---

## Executive Summary

This research evaluates Micro VMs as a fourth architecture option for our SEO Agent SaaS product. After extensive investigation, the **verdict is nuanced**: Micro VMs offer compelling isolation and cost characteristics, but introduce significant operational complexity. **Fly Machines emerges as the pragmatic "micro VM" solution** for our scale (10-1000 users), while **self-managed Firecracker on Hetzner dedicated servers** becomes attractive only at 500+ customers with dedicated DevOps capacity.

**Bottom Line Recommendation:**
1. **Start with Hybrid Architecture** (Kelp's original recommendation)
2. **Use Fly Machines** for any customers requiring strong isolation (enterprise tier)
3. **Evaluate self-managed Firecracker** at 500+ customers if unit economics demand it

---

## Table of Contents

1. [Technology Deep Dive](#1-technology-deep-dive)
2. [Technology Comparison Table](#2-technology-comparison-table)
3. [Architecture Design](#3-architecture-design)
4. [Cost Model](#4-cost-model)
5. [Feasibility Assessment](#5-feasibility-assessment)
6. [Real-World Examples](#6-real-world-examples)
7. [Verdict & Recommendations](#7-verdict--recommendations)

---

## 1. Technology Deep Dive

### 1.1 Firecracker (AWS)

**What it is:** Firecracker is an open-source Virtual Machine Monitor (VMM) purpose-built for serverless computing. It was developed by AWS for Lambda and Fargate, and is the foundation of AWS's serverless compute.

**How it works:**
- Written in Rust, runs in user space
- Uses Linux KVM (Kernel-based Virtual Machine) for hardware virtualization
- Creates "microVMs" — lightweight VMs with minimal device emulation
- Only 5 emulated devices: virtio-net, virtio-block, virtio-vsock, serial console, minimal keyboard
- RESTful API for VM management

**Key Performance Characteristics:**
- **Boot time:** <125ms (from API call to VM running)
- **Memory overhead:** <5 MiB per microVM
- **VM density:** Can pack thousands of microVMs on a single host
- **Supported platforms:** 64-bit Intel, AMD, and ARM with hardware virtualization

**What's Required:**
- Linux host with KVM enabled
- Kernel 4.14+ on host and guest
- Root filesystem image for guest
- Kernel image for guest

**Orchestration Options:**
- **firecracker-containerd:** Official integration allowing containerd to manage Firecracker microVMs as containers
- **Flintlock:** Community project (originally Weaveworks) for microVM lifecycle management with gRPC/HTTP API
- **Kata Containers:** Uses Firecracker as an optional VMM

**Networking:**
- VMs get virtio-net devices
- Requires host-side network configuration (bridge, NAT, or CNI plugins)
- tc-redirect-tap CNI plugin available for container networking

**Storage:**
- Block devices (virtio-block) backed by host files
- No persistent storage built-in — requires external solution
- Ephemeral by default (clean slate on each boot)

**Source:** https://firecracker-microvm.github.io/ | https://github.com/firecracker-microvm/firecracker

---

### 1.2 Cloud Hypervisor (Intel/Cloud Hypervisor Project)

**What it is:** An open-source VMM focused on modern cloud workloads, written in Rust, similar goals to Firecracker but with broader feature set.

**Key Differences from Firecracker:**

| Aspect | Firecracker | Cloud Hypervisor |
|--------|------------|------------------|
| Focus | Serverless, minimal | Cloud VMs, broader features |
| Windows Support | No | Yes |
| Hotplug | No | CPU, memory, PCI, device |
| Live Migration | No | Yes |
| Device Model | Minimal (5 devices) | Richer (virtio suite) |
| UEFI Boot | No | Yes |
| Memory Footprint | <5 MiB | Slightly higher |
| Boot Time | <125ms | ~150-200ms |

**When to use Cloud Hypervisor over Firecracker:**
- Need Windows guests
- Need hotplug capabilities
- Need live migration
- Need UEFI boot

**For our use case:** Firecracker's minimal approach is preferred — we don't need Windows, hotplug, or live migration.

**Source:** https://github.com/cloud-hypervisor/cloud-hypervisor

---

### 1.3 Fly Machines (Fly.io)

**What it is:** Fly.io's managed microVM platform, built on Firecracker. Provides fast-launching VMs with a simple REST API.

**Key Features:**
- **Boot time:** ~300ms from API call (includes network latency)
- **Start/stop:** Subsecond when VM already exists
- **Auto-sleep/wake:** Built-in auto_stop_machines and auto_start_machines
- **Pay per second:** Only charged while Machine is running
- **Stopped state:** Only charges ~$0.15/GB/month for rootfs storage
- **Global regions:** 35+ regions worldwide

**Pricing (shared-cpu-1x, which is our target):**

| Config | Running (month) | Stopped (month) |
|--------|-----------------|-----------------|
| shared-cpu-1x, 256MB | $2.02 | ~$0.15/GB rootfs |
| shared-cpu-1x, 512MB | $3.32 | ~$0.15/GB rootfs |
| shared-cpu-1x, 1GB | $5.92 | ~$0.15/GB rootfs |
| shared-cpu-1x, 2GB | $11.11 | ~$0.15/GB rootfs |

**Auto-stop/start Configuration:**
```toml
[[services]]
  auto_stop_machines = "stop"  # or "suspend" for faster wake
  auto_start_machines = true
  min_machines_running = 0
```

**Key Insight:** Fly Machines handle the "wake on request" pattern natively. Their Fly Proxy can automatically:
1. Receive HTTP request
2. Wake stopped Machine
3. Route request to Machine
4. Machine processes request
5. Machine sleeps after idle timeout

**For our use case:** This is the closest managed solution to what we want. The challenge is Telegram messages aren't HTTP — we'd need an HTTP proxy layer.

**Source:** https://fly.io/docs/machines/ | https://fly.io/docs/about/pricing/ | https://fly.io/blog/fly-machines/

---

### 1.4 Kata Containers

**What it is:** OCI-compatible container runtime that uses lightweight VMs instead of Linux namespaces for isolation.

**How it works:**
- Standard container workflow (Docker/containerd/CRI-O)
- Swaps runc for a VM-based runtime
- Supports multiple VMMs: QEMU, Cloud Hypervisor, Firecracker

**Key characteristics:**
- **Isolation:** Full VM isolation with container UX
- **Compatibility:** Works with Kubernetes, containerd, CRI-O
- **Overhead:** Higher than raw Firecracker (more abstraction layers)
- **Boot time:** 500ms-1s typical (slower than raw Firecracker)

**When to use:**
- Already have Kubernetes infrastructure
- Need drop-in VM isolation for existing containers
- Want vendor-neutral VM isolation

**For our use case:** Too heavyweight. We don't need Kubernetes compatibility, and the additional abstraction adds latency without benefit.

**Source:** https://katacontainers.io/ | https://github.com/kata-containers/kata-containers

---

### 1.5 QEMU microvm

**What it is:** A minimal machine type in QEMU inspired by Firecracker, designed for fast boot and small footprint.

**Key characteristics:**
- Minimal device model (ISA bus, virtio-mmio, minimal legacy)
- No PCI, no ACPI (optional)
- Boot time: ~100-200ms (similar to Firecracker)
- More mature ecosystem than Firecracker

**Limitations:**
- No hotplug
- No live migration
- Requires host kernel boot (can't boot from block device)

**For our use case:** QEMU microvm is viable but Firecracker is more purpose-built for our use case with better tooling.

**Source:** https://www.qemu.org/docs/master/system/i386/microvm.html

---

### 1.6 Unikernels (NanoVMs/Nanos)

**What it is:** Single-purpose, library operating systems compiled directly from application code. No general-purpose OS.

**NanoVMs/Nanos specifically:**
- Supports Node.js, Go, Python, Rust, C/C++
- Claims 2-3x performance improvement vs containers
- Boot time: Sub-second
- Minimal attack surface (no shell, no users, no unnecessary syscalls)

**Pros:**
- Excellent security (minimal attack surface)
- Fast boot
- Tiny footprint

**Cons:**
- **Exotic:** Limited ecosystem, debugging is hard
- **Node.js support:** Exists but not mainstream
- **Ops complexity:** Different operational model
- **Library compatibility:** Not everything works

**For our use case:** Too exotic. We need Node.js + filesystem + network, which unikernels support, but the operational complexity and debugging challenges outweigh benefits at our scale.

**Source:** https://nanovms.com/

---

### 1.7 gVisor (Google)

**What it is:** Application kernel that implements a substantial portion of the Linux system call interface in Go. Intercepts all container syscalls.

**Key characteristics:**
- **Not a VM:** Runs in user space, no hardware virtualization
- **Isolation:** System call filtering and interception
- **Performance:** Some overhead on syscall-heavy workloads
- **Compatibility:** Most Linux apps work

**Isolation comparison:**

| Technology | Isolation Level | Escape Difficulty |
|-----------|----------------|-------------------|
| Linux namespaces (Docker) | Process | CVEs exist |
| gVisor | Syscall interception | Harder |
| Firecracker/KVM | Hardware VM | Requires hypervisor escape |

**For our use case:** gVisor provides good isolation without the boot time of VMs, but doesn't provide the "scale to zero" capability we need. VMs can be stopped and resumed; gVisor containers must be running.

**Source:** https://gvisor.dev/

---

### 1.8 Hetzner Dedicated Servers

**Available options for running micro VMs:**

| Server | CPU | RAM | Storage | Price/mo |
|--------|-----|-----|---------|----------|
| AX41-NVMe | AMD Ryzen 5 3600 (6c/12t) | 64 GB DDR4 | 2x512 GB NVMe | ~$50-55 |
| AX42 | AMD Ryzen 7 PRO 8700GE (8c/16t) | 64 GB DDR5 ECC | 2x512 GB NVMe Gen4 | ~$55-60 |
| AX102 | AMD Ryzen 9 7950X3D (16c/32t) | 128 GB DDR5 ECC | 2x1.92 TB NVMe | ~$100-110 |
| AX162-R | AMD EPYC 9454P (48c/96t) | 256 GB DDR5 ECC | 2x1.92 TB NVMe | ~$200-250 |

**Can we run Firecracker on Hetzner?**
- **Yes**, Hetzner dedicated servers have bare metal access with KVM support
- No nested virtualization concerns (we have direct KVM access)
- Need to install and configure Linux kernel with KVM modules

**Capacity estimation (conservative):**

| Server | RAM | VMs @ 128MB each | VMs @ 256MB each |
|--------|-----|------------------|------------------|
| AX41 | 64 GB | 400-450 | 200-225 |
| AX42 | 64 GB | 400-450 | 200-225 |
| AX102 | 128 GB | 800-900 | 400-450 |
| AX162-R | 256 GB | 1500+ | 800-900 |

*Note: Assumes ~10-15% overhead for host OS, orchestration, and memory safety margin*

**Source:** https://www.hetzner.com/dedicated-rootserver/

---

## 2. Technology Comparison Table

| Technology | Boot Time | Memory/VM | Isolation | Ops Complexity | Cost Model | Best For |
|------------|-----------|-----------|-----------|----------------|------------|----------|
| **Firecracker** | <125ms | ~5MB + guest | Full VM | High | Self-managed | DIY serverless at scale |
| **Cloud Hypervisor** | ~150ms | ~10MB + guest | Full VM | High | Self-managed | Windows VMs, hotplug |
| **Fly Machines** | ~300ms API / <1s start | ~256MB+ | Full VM | Low | $2-12/mo running | Quick deployment, scale-to-zero |
| **Kata Containers** | ~500ms-1s | Higher | Full VM | Medium | Self-managed | K8s + VM isolation |
| **QEMU microvm** | ~150ms | ~10MB + guest | Full VM | Medium | Self-managed | Familiar QEMU workflow |
| **Unikernels** | <100ms | ~50MB | Full kernel | Very High | Self-managed | Security-critical, exotic |
| **gVisor** | ~50ms | Container | Syscall | Medium | Self-managed | Defense-in-depth |

---

## 3. Architecture Design

### 3.1 Micro VM Per Customer Architecture

```
┌─────────────────────────────────────────────────────────────────────────────┐
│                              CONTROL PLANE                                   │
│  ┌─────────────────┐  ┌─────────────────┐  ┌─────────────────┐              │
│  │  Telegram Proxy │  │   API Gateway   │  │  Cron Scheduler │              │
│  │   (Go/Rust)     │  │   (Node.js)     │  │   (Go/Node)     │              │
│  └────────┬────────┘  └────────┬────────┘  └────────┬────────┘              │
│           │                    │                    │                        │
│           └──────────┬─────────┴────────────────────┘                        │
│                      │                                                       │
│               ┌──────▼──────┐                                                │
│               │ VM Manager  │◄────── Customer → VM mapping (DB)              │
│               │ (flintlock/ │                                                │
│               │ custom API) │                                                │
│               └──────┬──────┘                                                │
└──────────────────────┼───────────────────────────────────────────────────────┘
                       │
         ┌─────────────┼─────────────┐
         │             │             │
         ▼             ▼             ▼
┌─────────────┐ ┌─────────────┐ ┌─────────────┐
│   Host 1    │ │   Host 2    │ │   Host N    │
│  (Hetzner)  │ │  (Hetzner)  │ │  (Hetzner)  │
│             │ │             │ │             │
│ ┌─────────┐ │ │ ┌─────────┐ │ │ ┌─────────┐ │
│ │ VM 1    │ │ │ │ VM 101  │ │ │ │ VM 201  │ │
│ │OpenClaw │ │ │ │OpenClaw │ │ │ │OpenClaw │ │
│ │+seo-mcp │ │ │ │+seo-mcp │ │ │ │+seo-mcp │ │
│ └─────────┘ │ │ └─────────┘ │ │ └─────────┘ │
│ ┌─────────┐ │ │ ┌─────────┐ │ │ ┌─────────┐ │
│ │ VM 2    │ │ │ │ VM 102  │ │ │ │ VM 202  │ │
│ │(stopped)│ │ │ │(running)│ │ │ │(stopped)│ │
│ └─────────┘ │ │ └─────────┘ │ │ └─────────┘ │
│     ...     │ │     ...     │ │     ...     │
│ ┌─────────┐ │ │ ┌─────────┐ │ │ ┌─────────┐ │
│ │ VM 100  │ │ │ │ VM 200  │ │ │ │ VM 300  │ │
│ └─────────┘ │ │ └─────────┘ │ │ └─────────┘ │
└─────────────┘ └─────────────┘ └─────────────┘
```

### 3.2 What Runs Inside Each Micro VM

**Option A: Full OpenClaw (Recommended for simplicity)**
```
VM Contents:
├── Alpine Linux (rootfs ~50-100MB)
├── Node.js/Bun runtime (~100MB)
├── OpenClaw (~50MB)
├── seo-mcp tools (~20MB)
└── Customer config (mounted volume)
    ├── memory/
    ├── google-creds.json
    └── config.yaml

Total rootfs: ~200-300MB
RAM required: 256-512MB
```

**Option B: Minimal Agent (Lower footprint)**
```
VM Contents:
├── Alpine Linux (minimal ~20MB)
├── Bun runtime (~50MB)
├── Custom SEO agent binary (~30MB)
└── Customer config (mounted)

Total rootfs: ~100-150MB
RAM required: 128-256MB
```

### 3.3 Component Details

**3.3.1 Telegram Proxy**
- Central service handling all Telegram webhook/polling
- Maps chat_id → customer_id → VM_id
- On message: Wake VM, forward request, wait for response, send back
- Technology: Go or Rust (fast, concurrent)

```
Telegram → Webhook → Proxy → Start VM → Forward → VM Responds → Proxy → Telegram
                     ↓
               ~300-500ms boot
                     +
               ~2-5s processing
                     =
               ~3-6s total
```

**3.3.2 Cron Scheduler**
- Central service managing scheduled tasks
- Stores schedules: customer_id, next_run, task_type
- On trigger: Wake VM, send task command, wait for completion

**3.3.3 VM Manager**
- API for creating, starting, stopping VMs
- Tracks VM → Host mapping
- Health checks and auto-recovery
- Options: Flintlock, custom Go service, or Fly Machines API

**3.3.4 Persistent Storage**
For configs, memory files, credentials:
- **Option A:** Volumes attached to each VM (Firecracker: file-backed block devices)
- **Option B:** Central storage (S3/Minio/NFS) mounted at boot
- **Recommendation:** Central storage with local caching for cost efficiency

**3.3.5 Networking**
- VMs need outbound internet (Google APIs, Telegram API)
- Options:
  - Bridge networking with NAT
  - Macvtap (deprecated in some Firecracker forks)
  - CNI plugins (tc-redirect-tap)
- Recommendation: Bridge + NAT (simplest)

**3.3.6 Updates (Rollout to 1000 VMs)**
- VMs boot from read-only base image
- Update = push new base image
- On next boot, VM uses new image
- For urgent updates: rolling restart (10-50 at a time)

---

## 4. Cost Model

### 4.1 Detailed Cost Comparison

#### Assumptions
- LLM costs: ~$5-7/user/month (same across all architectures)
- Typical customer usage: 5-10 interactions/day, 1 daily audit
- Average active time per customer: ~30 min/day
- Storage per customer: ~500MB

---

### 4.2 Architecture Costs

#### A. Shared Multi-Tenant (Current Hybrid Proposal)

| Scale | Infrastructure | Per-User Compute | Total/month | Per User |
|-------|---------------|------------------|-------------|----------|
| 10 users | 1x Hetzner VPS ~$10 | Shared | ~$10 | $1.00 |
| 100 users | 1x Hetzner dedicated ~$50 | Shared | ~$50 | $0.50 |
| 1000 users | 2x Hetzner dedicated ~$110 | Shared | ~$110 | $0.11 |

*Add LLM costs: +$5-7/user*

**Total per user: $5-8/user/month**

---

#### B. Full VPS Per Customer (QuantaClaw)

| Scale | Infrastructure | Per-User Compute | Total/month | Per User |
|-------|---------------|------------------|-------------|----------|
| 10 users | 10x VPS @ $5 | $5/user | $50 | $5.00 |
| 100 users | 100x VPS @ $5 | $5/user | $500 | $5.00 |
| 1000 users | 1000x VPS @ $5 | $5/user | $5,000 | $5.00 |

*Add LLM costs: +$5-7/user*

**Total per user: $10-12/user/month** ❌ Too expensive

---

#### C. Micro VM on Fly Machines

**Pricing model:**
- Running (shared-cpu-1x, 256MB): $0.0028/hour = $2.02/month if always on
- Stopped: ~$0.15/GB/month for rootfs

**With sleep-wake pattern (30 min active/day):**
- Running time: 30 min × 30 days = 15 hours/month
- Running cost: 15 hours × $0.0028 = $0.042/month
- Stopped time: 705 hours/month
- Stopped cost: 0.3 GB rootfs × $0.15 = $0.045/month
- **Per-customer compute: ~$0.09/month**

| Scale | Compute | Management | Total/month | Per User |
|-------|---------|------------|-------------|----------|
| 10 users | $0.90 | $10 (shared infra) | ~$11 | $1.10 |
| 100 users | $9.00 | $25 (proxy, scheduler) | ~$34 | $0.34 |
| 1000 users | $90.00 | $50 (larger proxies) | ~$140 | $0.14 |

*Add LLM costs: +$5-7/user*

**Total per user: $5-8/user/month** ✅ Competitive

---

#### D. Micro VM on Hetzner (Firecracker)

**Infrastructure:**
- AX42 (64GB): ~$55/month, can run ~250 VMs (256MB each)
- AX102 (128GB): ~$105/month, can run ~500 VMs

**Per-VM costs (amortized):**
- AX42: $55 / 250 = $0.22/VM/month
- AX102: $105 / 500 = $0.21/VM/month

| Scale | Servers | Server Cost | Ops Overhead | Total/month | Per User |
|-------|---------|-------------|--------------|-------------|----------|
| 10 users | 1x AX42 | $55 | +$50/mo* | ~$105 | $10.50 |
| 100 users | 1x AX42 | $55 | +$50/mo* | ~$105 | $1.05 |
| 500 users | 2x AX42 | $110 | +$100/mo* | ~$210 | $0.42 |
| 1000 users | 2x AX102 | $210 | +$150/mo* | ~$360 | $0.36 |

*Ops overhead = management infrastructure, monitoring, backup services*

*Add LLM costs: +$5-7/user*

**Total per user: $5-11/user/month** (cost drops significantly at scale)

---

### 4.3 Cost Comparison Summary

| Architecture | 10 users | 100 users | 1000 users | Break-even |
|-------------|----------|-----------|------------|------------|
| Shared Multi-tenant | $6-8 | $5.50-7.50 | $5-7 | Cheapest <500 |
| VPS per customer | $10-12 | $10-12 | $10-12 | Never cost-effective |
| **Fly Machines** | $6-8 | $5.50-7.50 | $5-7 | Similar to shared |
| **Firecracker/Hetzner** | $15-18 | $6-8 | $5-7 | Cost-effective >500 |

**Key Insight:** Fly Machines matches shared multi-tenant cost while providing full VM isolation. Self-managed Firecracker only becomes cost-effective at 500+ users due to fixed infrastructure and ops overhead.

---

## 5. Feasibility Assessment

### 5.1 Can We Run OpenClaw in a Firecracker MicroVM?

**Requirements:**
- Node.js/Bun: ✅ Works (Alpine + Node.js rootfs)
- Filesystem: ✅ virtio-block devices
- Network: ✅ virtio-net with NAT
- Minimum rootfs: ~150-300MB
- Minimum RAM: 256MB (comfortable), 128MB (tight)

**Build rootfs:**
1. Start with Alpine Linux base
2. Add Node.js/Bun
3. Add OpenClaw + dependencies
4. Add seo-mcp tools
5. Compress (~100-200MB compressed)

**Confidence: HIGH** — This is exactly what Fly.io does.

---

### 5.2 Can We Boot Fast Enough for Telegram?

**Timing breakdown:**

| Step | Time (Firecracker) | Time (Fly Machines) |
|------|-------------------|---------------------|
| Wake request | 10-50ms | 10-50ms |
| VM boot | 50-125ms | 300-500ms |
| Node.js init | 200-500ms | 200-500ms |
| OpenClaw init | 500-1000ms | 500-1000ms |
| **Total cold start** | **0.8-1.7s** | **1-2s** |
| Processing | 2-10s | 2-10s |
| **Total response** | **3-12s** | **3-12s** |

**Telegram expectations:**
- Shows "typing..." indicator
- Users expect response in <30s for complex queries
- <10s is good

**Verdict:** ✅ Fast enough. 3-12s total is acceptable.

**Optimizations available:**
- Keep recently-active VMs warm (don't sleep immediately)
- Use suspend instead of stop (faster resume, ~100ms)
- Preload common modules in base image

---

### 5.3 Operational Complexity

**Self-managed Firecracker on Hetzner:**

| Task | Complexity | Frequency |
|------|------------|-----------|
| Initial setup (Firecracker, networking, storage) | HIGH | Once |
| VM lifecycle management | MEDIUM | Continuous |
| Image updates/rollouts | MEDIUM | Weekly |
| Monitoring & alerting | HIGH | Setup once |
| Troubleshooting | HIGH | As needed |
| Capacity planning | MEDIUM | Monthly |
| Security patches (host) | MEDIUM | Monthly |
| Backup & recovery | MEDIUM | Weekly/Daily |

**Estimated effort:** 
- Initial: 2-4 weeks engineering
- Ongoing: 0.25-0.5 FTE for 100-500 users
- At 1000 users: 0.5-1 FTE

**Fly Machines:**

| Task | Complexity | Frequency |
|------|------------|-----------|
| Initial setup | LOW | Once |
| VM lifecycle (API calls) | LOW | Continuous |
| Image updates | LOW | Weekly |
| Monitoring | LOW | Fly dashboard |
| Troubleshooting | MEDIUM | As needed |
| Billing management | LOW | Monthly |

**Estimated effort:**
- Initial: 2-3 days
- Ongoing: Part-time (hours/month)

---

### 5.4 Is This Premature Optimization?

**Arguments FOR micro VMs now:**
- Fly Machines are easy (low barrier)
- Full isolation is compelling for enterprise customers
- Sleep-to-zero reduces cost for low-usage customers

**Arguments AGAINST micro VMs now:**
- Self-managed Firecracker is complex
- We have 0 customers — shouldn't over-engineer
- Hybrid architecture is simpler and cheaper at low scale

**Recommendation:** Start with hybrid, use Fly Machines for enterprise tier, evaluate Firecracker at 500+ users.

---

## 6. Real-World Examples

### 6.1 Companies Using Micro VMs for Multi-Tenant

| Company | Technology | Use Case |
|---------|------------|----------|
| **Fly.io** | Firecracker | Multi-tenant app hosting |
| **AWS Lambda** | Firecracker | Serverless functions |
| **AWS Fargate** | Firecracker | Serverless containers |
| **Koyeb** | Firecracker | Developer platform |
| **Northflank** | Firecracker | Cloud development |
| **Qovery** | Firecracker | Heroku alternative |
| **webapp.io** | Firecracker | Preview environments |

### 6.2 Node.js on Firecracker

**Fly.io's approach:**
- Docker image → OCI image → rootfs
- Node.js works natively
- No special modifications needed

**Performance considerations:**
- Cold start includes Node.js/V8 JIT warmup
- First request slower than subsequent
- Can mitigate with warmup scripts

### 6.3 Open Source Orchestrators

| Tool | Status | Features |
|------|--------|----------|
| **Flintlock** | Active (community) | gRPC API, Cloud Hypervisor + Firecracker |
| **firecracker-containerd** | Active (AWS) | containerd integration |
| **Kata Containers** | Active (CNCF) | K8s integration |
| **microvm.nix** | Active | NixOS integration |
| **ignite** | Deprecated | Was simple Firecracker wrapper |

**Recommendation:** Flintlock is the most promising for our use case — active community, supports both Firecracker and Cloud Hypervisor, gRPC/HTTP API.

---

## 7. Verdict & Recommendations

### 7.1 Option Verdicts

| Option | Verdict | When to Use |
|--------|---------|-------------|
| **Firecracker on Hetzner** | ⚠️ NOT YET | 500+ users, dedicated DevOps, cost optimization critical |
| **Fly Machines** | ✅ RECOMMENDED | Enterprise tier, strong isolation needed, any scale |
| **Hybrid (no micro VM)** | ✅ RECOMMENDED | Start here, most users, simplest |
| **Start hybrid → migrate** | ✅ BEST PATH | Grow with demand, optimize when needed |

### 7.2 Recommended Path Forward

#### Phase 1: MVP (0-100 users)
**Architecture:** Hybrid (shared compute + isolated data)

```
┌─────────────────────────────────────────┐
│         Shared OpenClaw Cluster         │
│  (1-2 Hetzner VPS, multi-tenant)        │
│                                         │
│  Customer isolation via:                │
│  - Separate DB rows                     │
│  - Separate storage directories         │
│  - Separate Google credentials          │
│  - Process-level separation (PM2)       │
└─────────────────────────────────────────┘

Cost: ~$50-100/month + LLM costs
Per-user: ~$5-8/month total
```

#### Phase 2: Enterprise Tier (10-100 users, subset)
**Add:** Fly Machines for customers wanting/paying for isolation

```
┌─────────────┐    ┌─────────────────────┐
│  Standard   │    │   Enterprise Tier   │
│   Tier      │    │                     │
│  (Hybrid)   │    │  Each customer gets │
│             │    │  dedicated Fly      │
│             │    │  Machine            │
│  $8/user    │    │                     │
│             │    │  $15-20/user        │
└─────────────┘    └─────────────────────┘
```

#### Phase 3: Scale Optimization (500+ users)
**Evaluate:** Self-managed Firecracker on Hetzner

- If Fly Machines cost becomes significant (>$500/month compute)
- If we have DevOps capacity
- Use Flintlock for orchestration
- 2x AX102 servers = 1000 VMs capacity

### 7.3 Technical Decision Tree

```
Customer signup:
├── Standard tier ($X/month)
│   └── Deploy to shared cluster (hybrid architecture)
│
└── Enterprise tier ($2X/month)
    └── Deploy dedicated Fly Machine
        └── auto_stop_machines = "suspend"
        └── auto_start_machines = true
        └── min_machines_running = 0
```

### 7.4 Migration Path

**From Hybrid to Micro VMs:**
1. Each customer already has isolated data (configs, creds)
2. Create VM per customer with their data mounted
3. Update routing to target individual VMs
4. Decommission shared cluster

**Reversible:** Can always go back if micro VMs prove problematic.

---

## Appendix A: Implementation Checklist for Fly Machines

If we proceed with Fly Machines for enterprise tier:

- [ ] Create Fly.io organization
- [ ] Build Docker image (Alpine + Node.js + OpenClaw + seo-mcp)
- [ ] Push to Fly registry
- [ ] Implement Telegram proxy service
  - [ ] Webhook handler
  - [ ] Customer → Machine mapping
  - [ ] Start/stop API integration
- [ ] Implement cron scheduler
  - [ ] Schedule storage
  - [ ] Machine wake-on-trigger
- [ ] Set up persistent storage (Fly Volumes or external S3)
- [ ] Configure auto_stop/auto_start in fly.toml
- [ ] Test cold start latency
- [ ] Monitoring & alerting

**Estimated effort:** 1-2 weeks engineering

---

## Appendix B: Implementation Checklist for Firecracker/Hetzner

If we proceed with self-managed Firecracker:

- [ ] Provision Hetzner dedicated server(s)
- [ ] Install Linux with KVM support
- [ ] Install Firecracker
- [ ] Install Flintlock or custom orchestration
- [ ] Configure networking (bridge, NAT)
- [ ] Build guest kernel and rootfs
- [ ] Create VM management API
- [ ] Implement Telegram proxy
- [ ] Implement cron scheduler
- [ ] Set up persistent storage solution
- [ ] Monitoring (Prometheus, Grafana)
- [ ] Alerting (PagerDuty, etc.)
- [ ] Backup solution
- [ ] Documentation

**Estimated effort:** 3-6 weeks engineering + ongoing ops

---

## Appendix C: Sources

1. Firecracker Official Site: https://firecracker-microvm.github.io/
2. Firecracker GitHub: https://github.com/firecracker-microvm/firecracker
3. Cloud Hypervisor: https://github.com/cloud-hypervisor/cloud-hypervisor
4. Fly.io Docs: https://fly.io/docs/machines/
5. Fly.io Pricing: https://fly.io/docs/about/pricing/
6. Fly.io Billing: https://fly.io/docs/about/billing/
7. Fly Machines Blog: https://fly.io/blog/fly-machines/
8. Kata Containers: https://github.com/kata-containers/kata-containers
9. gVisor: https://gvisor.dev/
10. Flintlock: https://github.com/liquidmetal-dev/flintlock
11. firecracker-containerd: https://github.com/firecracker-microvm/firecracker-containerd
12. QEMU microvm: https://www.qemu.org/docs/master/system/i386/microvm.html
13. NanoVMs: https://nanovms.com/
14. Hetzner Dedicated: https://www.hetzner.com/dedicated-rootserver/
15. Fly Autostop/Autostart: https://fly.io/docs/launch/autostop-autostart/

---

*Research completed by Kelp 🌿🔬*
*Document size: ~32KB*
