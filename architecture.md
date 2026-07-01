# Architecture — greytHR Auto BGV Trigger (Production)

## 1. Overview

A **NestJS** backend that lets many companies each connect their own greytHR account, stores their credentials **encrypted**, and runs a **per-tenant** polling job that detects new employees and triggers a consent-gated BGV. A small **Next.js** dashboard hosts the Connect screen; the public **candidate consent page** is plain server-rendered HTML from NestJS.

```
  Company admin (dashboard)                         Candidate (email link)
        |                                                   |
        v                                                   v
  Next.js Connect screen                        NestJS hosted consent page (HTML)
        |  POST /integrations/greythr/connect              |  POST /consent/:token
        v                                                   v
  ┌──────────────────────────── NestJS backend ─────────────────────────────┐
  │  ConnectionService.verifyAndSave                                         │
  │     -> GreythrClient.fetchToken (PROVE keys)                             │
  │     -> confirm Employee API role                                        │
  │     -> CryptoService.encrypt(secret)  ── key from Secrets Manager        │
  │     -> store row + start baseline + register per-tenant poll job         │
  │                                                                         │
  │  Scheduler (BullMQ)  ── poll job per tenant (every 20m) ──> SyncService  │
  │                                                    |                     │
  │        GreythrClient (per-tenant token in Redis) <─┘  diff vs seen-set   │
  │                                                    |                     │
  │        new hire -> BgvService.trigger -> Verification(PENDING_CONSENT)   │
  │        consent approved -> READY -> [seam] real BGV pipeline             │
  └──────────────────────────────────────────────────────────────────────────┘
        |                    |                    |
        v                    v                    v
   PostgreSQL           Redis (BullMQ +      Secrets Manager
   (Prisma)             token cache)         (encryption key)
```

---

## 2. Tenancy model

Every row and every job is scoped by `tenantId` (one tenant = one client company).

- **Tenant context** comes from a `TenantAuthGuard` + `@CurrentTenant()` decorator. In production this reads Recrivio's real session/JWT; for local dev it falls back to an `x-tenant-id` header. This is a **seam** — clearly marked, easy to replace.
- **Isolation** is enforced centrally: a Prisma scoping helper (or middleware) ensures queries carry `tenantId`; tests assert cross-tenant reads return nothing.

---

## 3. Data model (Prisma)

```prisma
model GreythrConnection {
  id                String   @id @default(cuid())
  tenantId          String   @unique
  domain            String                       // acme.greythr.com (plaintext)
  clientId          String                       // plaintext identifier
  clientSecretEnc   String                       // AES-256-GCM: "iv.tag.ciphertext" (base64)
  baselineComplete  Boolean  @default(false)
  status            ConnectionStatus @default(CONNECTED)
  lastSyncAt        DateTime?
  createdAt         DateTime @default(now())
  updatedAt         DateTime @updatedAt
}

enum ConnectionStatus { CONNECTED BROKEN DISABLED }

model SeenEmployee {                              // per-tenant "seen" set
  id          String   @id @default(cuid())
  tenantId    String
  externalId  String                             // greytHR employeeId
  firstSeenAt DateTime @default(now())
  @@unique([tenantId, externalId])
}

model Verification {
  id            String   @id @default(cuid())
  tenantId      String
  externalId    String                           // greytHR employeeId
  status        VerificationStatus @default(PENDING_CONSENT)
  candidate     Json                             // mapped from greytHR
  consentToken  String?  @unique                 // opaque token for hosted consent
  consentAt     DateTime?
  createdAt     DateTime @default(now())
  updatedAt     DateTime @updatedAt
  @@unique([tenantId, externalId])               // idempotency
}

enum VerificationStatus { PENDING_CONSENT NEEDS_DATA READY RUNNING COMPLETED CANCELLED }

model AuditLog {
  id        String   @id @default(cuid())
  tenantId  String
  action    String                               // CONNECTION_CREATED, BGV_TRIGGERED, CONSENT_GIVEN, ...
  detail    Json?
  createdAt DateTime @default(now())
}
```

**Idempotency** is enforced by the unique `(tenantId, externalId)` on `Verification` PLUS a BullMQ `jobId` of `greythr:{tenantId}:{externalId}` on trigger jobs.

---

## 4. Encryption design (AES-256-GCM)

- `CryptoService.encrypt(plaintext)` -> generates a random 12-byte IV, encrypts with AES-256-GCM under the 32-byte key, returns `"${ivB64}.${tagB64}.${ciphertextB64}"`.
- `CryptoService.decrypt(str)` -> splits the three parts, verifies the auth tag, returns plaintext (throws if tampered).
- **Key source:** a `KeyProvider` abstraction. Production implementation reads from AWS Secrets Manager / KMS; local dev reads `ENCRYPTION_KEY` (base64, 32 bytes). One interface, two implementations — the rest of the code never knows which.
- Only the **client secret** is encrypted. Domain and Client ID stay plaintext.

Why this shape: GCM gives confidentiality **and** tamper-detection in one pass; a per-encryption random IV means the same secret never yields the same ciphertext; keeping the key in a separate secrets manager means a stolen DB dump is useless.

---

## 5. Backend modules

```
backend/src/
  config/            config.module.ts            # env load + validation
  common/            tenant.guard.ts, current-tenant.decorator.ts, tenant-prisma.ts
  prisma/            prisma.module.ts, prisma.service.ts
  crypto/            crypto.module.ts, crypto.service.ts, key-provider.ts
  greythr/
    greythr.module.ts
    greythr.client.ts            # fetchToken (per-tenant, Redis cache), listEmployees (paged)
    greythr.types.ts
    connection.service.ts        # verifyAndSave, getDecryptedCreds, setStatus, disconnect
    connection.controller.ts     # POST connect, GET connection, DELETE disconnect, POST reconnect
  sync/
    sync.module.ts
    sync.service.ts              # baseline + diff, per tenant
    sync.processor.ts            # BullMQ 'baseline' + 'poll' handlers (job data: tenantId)
    sync.scheduler.ts            # add/remove per-tenant repeatable jobs; reconcile on boot
  bgv/
    bgv.module.ts
    bgv.service.ts               # trigger() (idempotent), confirmConsent() -> READY -> [seam]
    bgv.controller.ts            # GET /verifications (tenant-scoped)
    consent.controller.ts        # PUBLIC: GET /consent/:token (HTML), POST /consent/:token
  audit/             audit.service.ts
  app.module.ts
  main.ts                        # boot: reconcile schedules for CONNECTED tenants
```

---

## 6. Key flows

### Connect (verify -> encrypt -> store -> baseline)
1. `POST /integrations/greythr/connect` `{ domain, clientId, clientSecret }` (tenant-scoped).
2. `GreythrClient.fetchToken` with the supplied keys -> proves them (401/403 -> `GREYTHR_AUTH_FAILED`; DNS -> `GREYTHR_DOMAIN_INVALID`).
3. `confirmEmployeeRole` reads one employee (403 -> `GREYTHR_ROLE_MISSING`).
4. `CryptoService.encrypt(clientSecret)` -> upsert `GreythrConnection` (status `CONNECTED`).
5. Enqueue `baseline`, register repeatable `poll` job (`jobId: greythr-poll:{tenantId}`), write `AuditLog`.

### Poll (per tenant)
1. Repeatable job fires with `{ tenantId }`.
2. `GreythrClient` gets a cached token (Redis, per tenant; refresh on 401).
3. Page through employees; for each not in `SeenEmployee` and `baselineComplete`, call `BgvService.trigger`; upsert into `SeenEmployee`.
4. Update `lastSyncAt`. On repeated auth failure -> set status `BROKEN`, remove the repeatable job.

### Consent (hosted)
1. `trigger` creates `Verification(PENDING_CONSENT)` with a random `consentToken`; a link `${APP_BASE_URL}/consent/{token}` is sent to the candidate (email seam).
2. `GET /consent/:token` -> minimal HTML page (server-rendered, public) with an "I consent" button.
3. `POST /consent/:token` -> set `consentAt`, move to `READY`, write `AuditLog`, call the **BGV pipeline seam**. Token is single-use + expiring.

---

## 7. Scheduler management (multi-tenant + restart-safe)

- On connect -> add a repeatable job with fixed `jobId: greythr-poll:{tenantId}` (so only one schedule per tenant ever exists).
- On disconnect/disable/broken -> remove that repeatable job.
- On **app boot** -> `sync.scheduler` reconciles: for every `CONNECTED` connection, ensure its repeatable job exists; remove orphans. This makes restarts and multiple instances safe.

---

## 8. Reliability & isolation

- **Retries:** BullMQ `attempts: 5`, exponential `backoff`. 429/5xx -> throw -> retry.
- **401:** per-tenant token cache cleared + refetched once; sustained failure -> `BROKEN`.
- **Idempotency:** unique `(tenantId, externalId)` + trigger `jobId`.
- **Isolation:** all reads/writes carry `tenantId`; automated test asserts tenant A cannot read tenant B.
- **Audit:** connection, trigger, consent events logged.

---

## 9. Frontend (Next.js, App Router)

```
frontend/app/
  integrations/greythr/page.tsx          # server: fetch connection status
  integrations/greythr/connect-form.tsx  # client: Test & Save, error mapping, masked-secret state
frontend/lib/api.ts                      # calls backend; forwards tenant/session (seam)
```

- Not connected -> show the form (domain, Client ID, Client Secret, "Test & Save").
- Connected -> show status (domain, masked secret, `baselineComplete`, `lastSyncAt`) + Disconnect/Replace.
- `BROKEN` -> show a reconnect banner.

The **candidate consent page is NOT in Next.js** — it is public, single-page, and served as plain HTML by NestJS (`consent.controller.ts`) to keep it self-contained and off the authed dashboard.

---

## 10. Local infra (docker-compose)

```yaml
services:
  postgres:
    image: postgres:16
    environment: { POSTGRES_USER: recri, POSTGRES_PASSWORD: recri, POSTGRES_DB: recri }
    ports: ["5432:5432"]
  redis:
    image: redis:7
    ports: ["6379:6379"]
```

---

## 11. Endpoints

| Method | Path | Auth | Purpose |
|---|---|---|---|
| POST | `/integrations/greythr/connect` | tenant | verify + encrypt + save + start baseline |
| GET  | `/integrations/greythr/connection` | tenant | connection status |
| POST | `/integrations/greythr/reconnect` | tenant | re-verify + clear BROKEN |
| DELETE | `/integrations/greythr/connection` | tenant | disable + stop polling |
| GET  | `/verifications` | tenant | list verifications (scoped) |
| GET  | `/consent/:token` | public | hosted consent page (HTML) |
| POST | `/consent/:token` | public | record consent -> READY -> BGV seam |
| GET  | `/health` | none | liveness |

---

## 12. Production deltas (beyond this build)

- `KeyProvider` local-env impl -> AWS Secrets Manager / KMS impl.
- Tenant guard seam -> Recrivio's real auth.
- BGV pipeline seam -> the actual checking pipeline.
- Email seam -> real transactional email (consent links).
- Deploy in Mumbai region (data residency).