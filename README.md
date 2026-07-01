# greytHR Auto BGV Trigger (Production)

A multi-tenant integration that lets many client companies each connect their own
**greytHR** account, stores their credentials **encrypted**, and runs a
**per-tenant** scheduled poll that detects new employees and triggers a
consent-gated background verification (BGV). greytHR has **no webhooks**, so
detection is polling + a per-tenant "seen" set difference.

Two apps in one repo:

| App | Stack | Responsibility |
|---|---|---|
| `backend/` | NestJS + Prisma + BullMQ | API, per-tenant polling, AES-256-GCM encryption, hosted consent page |
| `frontend/` | Next.js (App Router) | Connect screen + connection status |

The **candidate consent page is plain server-rendered HTML from NestJS**
(`/consent/:token`) — public, single-page, and deliberately off the authed
dashboard.

> Source of truth: [`plan.md`](plan.md) and [`architecture.md`](architecture.md).

---

## Prerequisites

- **Node.js 20+** and npm
- **Docker** (for local Postgres + Redis via `docker-compose`)

---

## Quick start

### 1. Start infra (Postgres + Redis)

```bash
docker compose up -d
```

Both containers expose health checks; `docker compose ps` should show them
`healthy`.

### 2. Backend

```bash
cd backend
npm install

# Create .env from the template, then generate a real 32-byte encryption key:
cp .env.example .env
node -e "console.log('base64:'+require('crypto').randomBytes(32).toString('base64'))"
# → paste the output as ENCRYPTION_KEY in backend/.env
```

Apply the schema and start the API:

```bash
npx prisma migrate deploy      # or: npm run prisma:migrate  (dev, creates/edits migrations)
npm run prisma:generate
npm run start:dev              # http://localhost:3000
```

On boot the backend **reconciles per-tenant poll schedules** against all
`CONNECTED` connections (restart-safe — see architecture.md §7).

### 3. Frontend

```bash
cd frontend
npm install
cp .env.example .env           # BACKEND_BASE_URL + DEV_TENANT_ID (dev seam)
npm run dev                    # http://localhost:3001
```

Open **http://localhost:3001/integrations/greythr**.

---

## Environment variables (`backend/.env`)

| Var | Purpose |
|---|---|
| `PORT` | API port (default 3000) |
| `APP_BASE_URL` | Used to build hosted consent links `${APP_BASE_URL}/consent/{token}` |
| `GREYTHR_BASE_URL` | greytHR API base (default `https://api.greythr.com`) |
| `POLL_INTERVAL_MS` | Per-tenant poll interval (default 1200000 = 20 min) |
| `DATABASE_URL` | Postgres connection string |
| `REDIS_HOST` / `REDIS_PORT` | Redis (BullMQ + token cache) |
| `ENCRYPTION_KEY` | `base64:<32-byte key>` — **local dev only**; prod pulls from a secrets manager |

Required env is **validated at boot** ([`env.validation.ts`](backend/src/config/env.validation.ts));
a missing/short key fails fast with an actionable message.

---

## Tests

```bash
cd backend && npx jest
```

- [`crypto.service.spec.ts`](backend/src/crypto/crypto.service.spec.ts) — AES-256-GCM
  round-trip, random-IV uniqueness, tamper/wrong-key rejection.
- [`bgv.service.spec.ts`](backend/src/bgv/bgv.service.spec.ts) — **cross-tenant
  isolation** (tenant A cannot read tenant B's verifications), shared-externalId
  safety, idempotent trigger, and consent → `READY` single-use token.

---

## How to demo (maps to plan.md acceptance criteria)

Below, `curl` uses the dev auth seam (`x-tenant-id`). In production this header
is replaced by real session/JWT auth ([`tenant.guard.ts`](backend/src/common/tenant.guard.ts)).

**AC1 — infra + apps start.** `docker compose up -d`, then start backend +
frontend as above. `curl localhost:3000/health` → `{"status":"ok"}`.

**AC2 — precise failure, nothing saved.** With bad keys:

```bash
curl -s -X POST -H "x-tenant-id: acme" -H "content-type: application/json" \
  -d '{"domain":"acme.greythr.com","clientId":"bad","clientSecret":"bad"}' \
  localhost:3000/integrations/greythr/connect
# → {"code":"GREYTHR_AUTH_FAILED", ...}   (machine-readable code → friendly UI copy)
curl -s -H "x-tenant-id: acme" localhost:3000/integrations/greythr/connection
# → connected:false   (verify-before-persist: nothing was written)
```

**AC3 — secret stored as ciphertext.** After a *successful* connect, inspect the
row — the secret is never plaintext:

```bash
docker compose exec postgres psql -U recri -d recri \
  -c 'SELECT "domain","clientId", left("clientSecretEnc",24) AS secret_ciphertext FROM "GreythrConnection";'
# clientSecretEnc is "iv.tag.ciphertext" (base64) — three dot-separated parts, never the raw secret.
```

**AC4 — baseline triggers nothing.** On connect, a `baseline` job records the
full roster into `SeenEmployee` and sets `baselineComplete=true`, creating
**zero** verifications:

```bash
curl -s -H "x-tenant-id: acme" localhost:3000/verifications   # → []
```

**AC5 — a new hire triggers exactly one verification.** Add an employee in
greytHR; on the next poll the set difference finds it and enqueues one trigger
(`jobId: greythr:{tenant}:{externalId}`), creating one
`Verification(PENDING_CONSENT)`. Re-polling never duplicates it (unique
`(tenantId, externalId)` + jobId dedup).

**AC6 — two tenants, isolated.** Connect a second company with a different
`x-tenant-id`; each has its own repeatable poll job and its own rows.
`GET /verifications` only ever returns the calling tenant's rows (proven by the
isolation test).

**AC7 — consent advances to READY.** Open the hosted link logged at trigger time
(`bgv.trigger.created ... consentLink=...`), click **I consent** →
the verification moves to `READY`, `consentAt` is set, the token is burned
(single-use), and the BGV pipeline seam is called. You can reproduce the consent
round-trip directly:

```bash
# seed one PENDING_CONSENT row, then drive the public page:
curl -s localhost:3000/consent/<token>            # GET → HTML with candidate name + button
curl -s -X POST localhost:3000/consent/<token>    # POST → READY; re-GET → 404 (single-use)
```

**AC8 — no duplicates, restart-safe.** Restart the backend: boot reconciliation
re-creates exactly one poll schedule per `CONNECTED` tenant and removes orphans;
existing employees are already in `SeenEmployee`, so nothing re-triggers.

**AC9 — revoked keys → BROKEN.** Revoke the keys in greytHR. The next poll's
sustained auth failure flips the connection to `BROKEN`, removes its poll job,
and the dashboard shows a **reconnect** banner.

---

## Architecture at a glance

```
Dashboard (Next.js)                         Candidate (email link)
   POST /integrations/greythr/connect          GET/POST /consent/:token  (public HTML)
        │                                            │
        ▼                                            ▼
   ConnectionService.verifyAndSave           ConsentController → BgvService.confirmConsent
     → GreythrClient.fetchToken (prove keys)      → status READY → [SEAM] real BGV pipeline
     → confirmEmployeeRole
     → CryptoService.encrypt(secret)  ── key from KeyProvider (env now, Secrets Manager later)
     → upsert connection (CONNECTED)
     → enqueue baseline + register per-tenant poll job

   Scheduler (BullMQ) ── poll job per tenant (every 20m) ──▶ SyncService
       GreythrClient (per-tenant token cached in Redis) ──▶ diff vs SeenEmployee
       new hire ──▶ BgvService.trigger ──▶ Verification(PENDING_CONSENT)

   PostgreSQL (Prisma)   Redis (BullMQ + token cache)   [SEAM] Secrets Manager (key)
```

### Reliability & security

- **Encryption:** AES-256-GCM, random IV per encryption, tamper-detecting auth
  tag. Only the client secret is encrypted; domain + Client ID stay plaintext.
  The secret is never logged, never returned, masked in the API.
- **Idempotency:** unique `(tenantId, externalId)` on `Verification` +
  BullMQ trigger `jobId: greythr:{tenantId}:{externalId}`.
- **Retries:** BullMQ `attempts: 5`, exponential backoff, `removeOnComplete`.
  401 → per-tenant token cache cleared + refetched once; sustained auth failure
  → `BROKEN` + poll job removed.
- **Isolation:** every query is scoped by `tenantId`; an automated test asserts
  cross-tenant reads return nothing.
- **Audit:** connection, trigger, and consent events recorded (`AuditLog`).

---

## Seams (wired to real systems in production — each is commented in code)

| Seam | Where | Dev behaviour | Production |
|---|---|---|---|
| **Auth / tenant** | [`tenant.guard.ts`](backend/src/common/tenant.guard.ts) | `x-tenant-id` header | Recrivio session/JWT |
| **Encryption key** | [`key-provider.ts`](backend/src/crypto/key-provider.ts) | `ENCRYPTION_KEY` env | AWS Secrets Manager / KMS |
| **greytHR token contract** | [`greythr.client.ts` `requestToken()`](backend/src/greythr/greythr.client.ts) | best-effort shape | confirm vs official Postman/Swagger |
| **BGV pipeline** | [`bgv.service.ts` `handOffToBgvPipeline()`](backend/src/bgv/bgv.service.ts) | logged no-op | real checking pipeline |
| **Consent email** | [`bgv.service.ts` `trigger()`](backend/src/bgv/bgv.service.ts) | link logged | transactional email |

> ⚠️ **greytHR token/employee API shapes are not yet confirmed** against the
> official Postman/Swagger. They are isolated to `requestToken()` and the
> `// confirm` fields in [`greythr.types.ts`](backend/src/greythr/greythr.types.ts)
> and the candidate mapper, so a correction touches nothing else. A live connect
> against real greytHR requires confirming these first.

---

## Endpoints

| Method | Path | Auth | Purpose |
|---|---|---|---|
| POST | `/integrations/greythr/connect` | tenant | verify + encrypt + save + start baseline |
| GET | `/integrations/greythr/connection` | tenant | connection status (masked) |
| POST | `/integrations/greythr/reconnect` | tenant | re-verify + clear BROKEN |
| DELETE | `/integrations/greythr/connection` | tenant | disable + stop polling |
| GET | `/verifications` | tenant | list verifications (scoped) |
| GET | `/consent/:token` | public | hosted consent page (HTML) |
| POST | `/consent/:token` | public | record consent → READY → BGV seam |
| GET | `/health` | none | liveness |
