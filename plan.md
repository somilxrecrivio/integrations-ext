# Plan — greytHR Auto BGV Trigger (Production)

## Goal

When any client company adds a new employee in their greytHR account, automatically create a background verification (BGV) in Recrivio — with each company self-onboarding through a Connect screen, their credentials stored encrypted, and no redeploys to add a company.

Because **greytHR has no webhooks**, detection is by **scheduled polling** per company, with new-hire detection via a stored "seen" set. Latency = poll interval (default 20 min).

---

## What makes this the production version (vs the env MVP)

| Concern | Env MVP (rejected) | Production (this plan) |
|---|---|---|
| Companies | 1 (hardcoded in env) | Many (one row per company) |
| Onboarding | Edit env + redeploy | Self-service Connect screen |
| Secret storage | Plaintext in env | **AES-256-GCM**, key in secrets manager |
| Poll loop | Single | One repeatable job **per tenant** |
| Consent | Manual endpoint | **Hosted consent flow** (DPDP lawful basis) |

---

## Scope

### In scope

- **Multi-tenant connection store** — `greythr_connections`, one row per company (tenant), holding domain, client ID, and the **encrypted** client secret.
- **Connect greytHR screen** (Next.js) — a company pastes domain + Client ID + Client Secret; the backend **verifies by fetching one token** (and confirms the Employee API role) before saving anything; on success it encrypts + stores and starts the baseline.
- **AES-256-GCM encryption** of the client secret; key sourced from a secrets manager (env-provided key for local dev).
- **Per-tenant polling** — a BullMQ repeatable job per connected tenant; token cached per tenant in Redis, refreshed on 401.
- **Baseline sync per tenant** — record the existing roster, trigger nothing.
- **New-hire detection** — per-tenant "seen" set + set difference.
- **BGV trigger with a hosted consent gate** — new hire -> `Verification` in `PENDING_CONSENT` -> candidate approves on a hosted page -> moves to `READY` -> hands off to the real BGV pipeline (seam).
- **Connection lifecycle** — statuses `CONNECTED / BROKEN / DISABLED`; broken connections stop polling and surface a "reconnect" prompt.
- **Tenant isolation** — every query scoped by `tenantId`, enforced centrally, with tests asserting cross-tenant reads fail.
- **Audit log** — connection and trigger events recorded (for DPDP/audit).

### Seams (wired to existing systems, not built here)

- **Auth / tenant context** — a guard + `@CurrentTenant()` decorator with a clear seam to Recrivio's real auth (dev falls back to an `x-tenant-id` header).
- **Real BGV checking pipeline** — the trigger hands off via a documented seam; the checks themselves are the existing pipeline.

---

## Acceptance criteria

1. `docker compose up` starts Postgres + Redis; backend and frontend start locally.
2. A company can open the Connect screen, enter greytHR keys, and get **immediate** success or a precise failure — with nothing saved on failure.
3. On successful connect, the stored secret is **ciphertext** in the DB (verifiable), never plaintext.
4. Connecting kicks off a baseline that records the roster and triggers **zero** verifications.
5. Adding a new employee in greytHR later results in **exactly one** `Verification` (`PENDING_CONSENT`) for the correct tenant.
6. Two companies connected at once poll independently; neither sees the other's data.
7. The candidate opens the hosted consent link, approves, and the verification advances to `READY` and calls the BGV seam.
8. Re-polling never duplicates a verification; restarting the service never re-triggers existing employees or loses schedules.
9. Revoking keys in greytHR -> the connection flips to `BROKEN`, polling stops, and the UI shows "reconnect".

---

## Build phases

1. **Foundations** — Nest scaffold, Prisma schema + migration, config/env validation, docker-compose, CryptoModule (AES-256-GCM), tenant guard seam.
2. **Connection + Connect screen** — verify-and-save flow (fetch token, confirm role, encrypt, store); Next.js Connect page + status page.
3. **Baseline + per-tenant polling** — GreythrClient (per-tenant token cache), SyncService diff, BullMQ processor, scheduler that adds/removes per-tenant jobs and reconciles on boot.
4. **Trigger + hosted consent** — BgvService (idempotent trigger, PENDING_CONSENT), hosted consent page (plain HTML from NestJS), consent -> READY -> BGV seam.
5. **Lifecycle + hardening** — BROKEN/DISABLED transitions, reconnect, audit log, isolation tests, 401 refresh / 429 backoff.

---

## Environment variables

```
# App
PORT=3000
APP_BASE_URL=https://app.recrivio.example      # used to build hosted consent links

# greytHR
GREYTHR_BASE_URL=https://api.greythr.com

# Polling
POLL_INTERVAL_MS=1200000                        # 20 minutes

# Infra
DATABASE_URL=postgresql://recri:recri@localhost:5432/recri?schema=public
REDIS_HOST=localhost
REDIS_PORT=6379

# Encryption (LOCAL DEV ONLY — prod pulls the key from a secrets manager)
ENCRYPTION_KEY=base64:...32-byte-key...          # 32 bytes, base64-encoded
```

> The greytHR **token-request body/auth style** (Basic vs form vs JSON) must be confirmed against greytHR's official Postman/Swagger. It is isolated in one method so it can be corrected without touching anything else.

---

## Security & compliance notes

- Encrypt only the **secret**; domain and Client ID are identifiers and stored plaintext.
- **Verify before persist** — never store unverified keys.
- **Never echo the secret** back to the browser; show a masked hint + "Replace".
- Encryption key lives in a **secrets manager**, separate from the DB (env fallback only for local dev).
- Hosted consent captures the **DPDP lawful basis** before any check runs; audit log records who/when.
- Mumbai-region hosting for data residency (deployment concern, noted for infra).