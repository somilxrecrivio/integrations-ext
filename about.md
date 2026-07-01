# About This Project — A Complete Beginner's Guide

Welcome! This document explains the **greytHR Auto BGV Trigger** from the ground
up. It assumes you know a little programming but nothing about this project, the
tools it uses, or the domain it lives in. Read it top-to-bottom and you'll
understand *what* it does, *why* it's built this way, and *how* every piece fits
together.

If you want the short technical spec instead, read [`plan.md`](plan.md) and
[`architecture.md`](architecture.md). If you just want to run it, read the
[`README.md`](README.md). This file is the *learning* document.

---

## Table of contents

1. [The problem in plain English](#1-the-problem-in-plain-english)
2. [The 60-second summary](#2-the-60-second-summary)
3. [Key words you need to know (glossary)](#3-key-words-you-need-to-know-glossary)
4. [The big picture (with a diagram)](#4-the-big-picture-with-a-diagram)
5. [The technologies, and why each one is here](#5-the-technologies-and-why-each-one-is-here)
6. [How the code is organized](#6-how-the-code-is-organized)
7. [The data model — what we store and why](#7-the-data-model--what-we-store-and-why)
8. [Walking through the four main journeys](#8-walking-through-the-four-main-journeys)
9. [How we keep companies' data separate (multi-tenancy)](#9-how-we-keep-companies-data-separate-multi-tenancy)
10. [How we keep secrets safe (encryption)](#10-how-we-keep-secrets-safe-encryption)
11. [How the "check every 20 minutes" part works (queues & jobs)](#11-how-the-check-every-20-minutes-part-works-queues--jobs)
12. [Making it reliable: retries, idempotency, restarts](#12-making-it-reliable-retries-idempotency-restarts)
13. ["Seams" — the parts intentionally left as plug-in points](#13-seams--the-parts-intentionally-left-as-plug-in-points)
14. [Run it yourself, step by step](#14-run-it-yourself-step-by-step)
15. [How to find your way around the code](#15-how-to-find-your-way-around-the-code)
16. [Frequently asked "wait, why?" questions](#16-frequently-asked-wait-why-questions)

---

## 1. The problem in plain English

**Recrivio** does *background verification* (BGV) — the checks a company runs on a
new hire (previous employment, education, criminal record, etc.).

Many of Recrivio's client companies track their employees in a HR system called
**greytHR**. When a company hires someone new, that person appears in greytHR.
Recrivio wants that to *automatically* kick off a background check — no one has to
remember to do it by hand.

Three things make this harder than it sounds:

1. **There are many companies, not one.** Each company has its own greytHR
   account and its own login keys. We can't hard-code anything.
2. **greytHR can't call us.** Modern systems often send a "webhook" — a little
   notification — when something changes. greytHR **has no webhooks**. So we can't
   wait to be told about a new employee; we have to *go and look*, regularly.
3. **Personal data is sensitive.** We're storing companies' secret API keys and
   candidates' personal details. That has to be encrypted, access-controlled, and
   (for privacy law like India's **DPDP**) the candidate must *consent* before we
   run checks on them.

This project solves all three.

---

## 2. The 60-second summary

- A company opens a **Connect screen**, pastes in their greytHR **domain**,
  **Client ID**, and **Client Secret**, and clicks **Test & Save**.
- We immediately *test* those keys by asking greytHR for a token. If they're
  wrong, we say so and **save nothing**. If they're right, we **encrypt** the
  secret and store it.
- Right after connecting, we take a **baseline**: we record everyone who *already*
  works there — so we don't treat existing staff as "new hires".
- Then, **every 20 minutes**, for *each* connected company, we fetch the current
  employee list and compare it to what we've seen before. Anyone new triggers a
  **verification**.
- A new verification starts in `PENDING_CONSENT`. The candidate gets a link to a
  simple web page, clicks **"I consent"**, and the verification moves to `READY`
  and is handed off to the real checking pipeline.
- Everything is kept strictly **separate per company**, everything is **logged**,
  and the system **survives restarts** without losing schedules or re-doing work.

---

## 3. Key words you need to know (glossary)

Read this once; the rest of the document will make much more sense.

| Term | What it means here |
|---|---|
| **BGV** | Background Verification — the checks run on a new hire. |
| **greytHR** | A third-party HR system that our client companies use. We read their employee lists from it. |
| **Tenant** | *One client company.* "Multi-tenant" means one running system serves many companies, keeping each one's data private. A tenant is identified by a `tenantId`. |
| **Domain / Client ID / Client Secret** | The three things greytHR gives a company to access its API. The **secret** is like a password — it must be protected. |
| **Token** | A short-lived pass. We swap the Client ID + Secret for a token, then use the token to make API calls. Tokens expire, so we refresh them. |
| **Poll / Polling** | Repeatedly asking "anything new?" on a timer, because greytHR won't tell us on its own. |
| **Baseline** | The first full snapshot of existing employees, recorded so they're *not* mistaken for new hires. |
| **Seen set** | The list of employee IDs we've already processed for a tenant. New hire = "in greytHR but not in our seen set". |
| **Verification** | Our record that a background check should happen for one person. It has a status like `PENDING_CONSENT` → `READY`. |
| **Consent** | The candidate's explicit "yes, you may check me". Legally required before checks run. Captured on a hosted web page. |
| **Encryption (AES-256-GCM)** | Scrambling the secret so a stolen database is useless without the separate key. "GCM" also detects tampering. |
| **Seam** | A deliberately-marked spot where a simple local version is plugged in now, and a real production system will be plugged in later (e.g. real login, real email). |
| **Queue / Job / Worker** | A to-do list (queue) of tasks (jobs) that background workers pick up and run. Lets slow work happen reliably outside the web request. |
| **NestJS / Next.js / Prisma / BullMQ / Redis / Postgres** | The tools. Explained in [section 5](#5-the-technologies-and-why-each-one-is-here). |

---

## 4. The big picture (with a diagram)

There are **two applications** in this repo and **two databases**.

```
  ┌─ A COMPANY ADMIN ─┐                          ┌─ A JOB CANDIDATE ─┐
  │  (uses a browser) │                          │  (clicks an email │
  └─────────┬─────────┘                          │       link)       │
            │                                     └─────────┬─────────┘
            ▼                                               ▼
  ┌───────────────────────┐                    ┌──────────────────────────┐
  │  FRONTEND (Next.js)    │                    │  a public web page served │
  │  "Connect greytHR"     │                    │  directly by the backend  │
  │  screen at :3001       │                    │  at /consent/:token       │
  └───────────┬────────────┘                    └──────────────┬───────────┘
              │  calls                                          │
              ▼                                                 ▼
  ┌───────────────────────────────── BACKEND (NestJS) at :3000 ─────────────────┐
  │                                                                             │
  │   Verify keys → encrypt secret → save connection → start baseline           │
  │   Every 20 min per company: fetch employees → find new ones → make          │
  │   verifications → send consent links                                        │
  │   Consent received → mark READY → hand to the real BGV pipeline (seam)       │
  │                                                                             │
  └───────┬──────────────────────────┬───────────────────────────┬─────────────┘
          ▼                          ▼                           ▼
   ┌──────────────┐          ┌────────────────┐          ┌────────────────────┐
   │  PostgreSQL  │          │     Redis      │          │  Secrets Manager   │
   │ (our records:│          │ (job queue +   │          │ (the encryption    │
   │  connections,│          │  cached greytHR│          │  key) — a SEAM;    │
   │  verifications)          │  tokens)       │          │  local dev uses an │
   └──────────────┘          └────────────────┘          │  env var instead)  │
                                                          └────────────────────┘
```

- **Frontend (Next.js)** = the dashboard the *company admin* sees. Just the
  Connect screen and status.
- **Backend (NestJS)** = the brain. All the logic, the polling, the encryption,
  and the candidate's consent page (which is *not* part of the Next.js app — more
  on that below).
- **PostgreSQL** = the permanent store for our own records.
- **Redis** = temporary/fast storage: the job queue and the cached greytHR tokens.

> **Why is the candidate's consent page served by the backend, not the frontend?**
> Because it's *public* (no login), *self-contained* (one page, one button), and
> should stay off the company's authenticated dashboard entirely. It's simplest
> and safest as plain HTML straight from the backend.

---

## 5. The technologies, and why each one is here

You don't need prior experience with these — here's the mental model for each.

- **TypeScript** — JavaScript with type checking. Catches mistakes before the code
  runs. Both apps are written in it.
- **NestJS** (backend framework) — organizes backend code into tidy building
  blocks called **modules**, **services** (logic), and **controllers** (the
  HTTP endpoints). Think of it as a filing system that also wires everything
  together for you ("dependency injection" — you ask for a thing, Nest hands it to
  you).
- **Next.js** (frontend framework) — builds the web dashboard using React. "App
  Router" is its modern way of organizing pages by folder.
- **Prisma** (database toolkit) — lets us describe our tables in one file
  (`schema.prisma`) and then read/write them with normal-looking code instead of
  raw SQL. It also generates the SQL "migration" that creates the tables.
- **PostgreSQL** (a.k.a. Postgres) — the relational database that permanently
  stores our records.
- **Redis** — a very fast in-memory store. We use it for two things: the job queue
  and caching greytHR tokens so we don't re-fetch them constantly.
- **BullMQ** — a job-queue library that runs *on top of* Redis. It's how we
  schedule "poll this company every 20 minutes" and run background work with
  automatic retries.
- **Docker / docker-compose** — a way to run Postgres and Redis on your machine
  with one command, without installing them manually.
- **Node's `crypto`** — the built-in encryption library. We use it for AES-256-GCM.

---

## 6. How the code is organized

```
integrations-greythr/
├─ docker-compose.yml      ← starts Postgres + Redis locally
├─ README.md               ← how to run it + how to demo it
├─ about.md                ← THIS file
├─ plan.md, architecture.md← the specs
│
├─ backend/                ← the NestJS "brain"
│  ├─ prisma/
│  │  ├─ schema.prisma     ← the database shape (tables + fields)
│  │  └─ migrations/       ← the SQL that creates those tables
│  └─ src/
│     ├─ main.ts           ← the entry point: boots the app, reconciles schedules
│     ├─ app.module.ts     ← the master wiring: lists every module
│     ├─ config/           ← loads & validates environment variables at startup
│     ├─ common/           ← shared bits: the auth "seam", the Redis connection
│     ├─ prisma/           ← the database connection service
│     ├─ crypto/           ← encryption + the key source (a seam)
│     ├─ greythr/          ← talking to greytHR + the connect/verify/save flow
│     ├─ sync/             ← the polling engine (baseline + diff + scheduler)
│     ├─ bgv/              ← verifications + the hosted consent page
│     ├─ audit/            ← the audit log (who did what, when)
│     └─ health/           ← a simple "is it alive?" endpoint
│
└─ frontend/               ← the Next.js dashboard
   ├─ lib/api.ts           ← how the dashboard talks to the backend (a seam)
   └─ app/integrations/greythr/
      ├─ page.tsx          ← the Connect screen (server-rendered)
      ├─ connect-form.tsx  ← the interactive form (runs in the browser)
      └─ actions.ts        ← server-side glue between the form and the backend
```

**The NestJS mental model.** Each folder under `src/` is usually a **module**
bundling three kinds of files:

- a **`*.service.ts`** — the *logic* (e.g. "encrypt this", "find new employees").
- a **`*.controller.ts`** — the *HTTP endpoints* (e.g. "when someone POSTs to
  `/integrations/greythr/connect`, call this service").
- a **`*.module.ts`** — the *wiring* that says which services/controllers belong
  here and what it shares with other modules.

Services never talk to HTTP directly, and controllers never contain business
logic — that separation keeps things testable and easy to follow.

---

## 7. The data model — what we store and why

These are the four tables (defined in
[`backend/prisma/schema.prisma`](backend/prisma/schema.prisma)). Every table has a
`tenantId` so we always know *which company* a row belongs to.

1. **`GreythrConnection`** — one row per connected company. Holds the `domain`,
   `clientId`, the **encrypted** secret (`clientSecretEnc`), whether the baseline
   is done, and a `status` (`CONNECTED`, `BROKEN`, or `DISABLED`).
   - *Only one connection per company:* enforced by making `tenantId` unique.

2. **`SeenEmployee`** — the "seen set". One row per (company, employee) we've
   already processed. This is what makes new-hire detection possible: *new hire =
   present in greytHR but absent here*.
   - *No duplicates:* enforced by a unique `(tenantId, externalId)` pair.

3. **`Verification`** — one row per background check. Holds the candidate's mapped
   details (`candidate`), a `status` (`PENDING_CONSENT` → `READY` → …), a
   single-use `consentToken`, and when consent was given.
   - *Exactly one per employee per company:* enforced by unique
     `(tenantId, externalId)`. This is a core safety net (see idempotency below).

4. **`AuditLog`** — an append-only history: "connection created", "BGV triggered",
   "consent given", etc. Important for privacy compliance and debugging.

> `externalId` is greytHR's employee ID. Two *different* companies can have an
> employee with the same greytHR ID and it's fine — because uniqueness is always
> *per tenant* (`tenantId` + `externalId`), never global.

---

## 8. Walking through the four main journeys

### Journey A — Connecting a company (verify → encrypt → save)

1. The admin fills in the form and clicks **Test & Save**. The browser sends the
   three values to the backend's `POST /integrations/greythr/connect`.
2. [`ConnectionService.verifyAndSave`](backend/src/greythr/connection.service.ts)
   runs. **First it proves the keys work** by asking greytHR for a token and then
   reading one employee (to confirm the keys have the right permissions).
3. If anything fails, it throws an error with a *machine-readable code* like
   `GREYTHR_AUTH_FAILED`. The controller turns that into a clear HTTP error, and
   the frontend shows friendly copy. **Nothing is saved on failure.**
4. If it succeeds, it **encrypts only the secret**, saves the connection as
   `CONNECTED`, enqueues a **baseline** job, registers the **every-20-minutes poll**
   for this company, and writes an audit entry.
5. The response back to the browser is a *masked* status (`secretMask: "••••••••"`)
   — the real secret never travels back.

### Journey B — Baseline (record who's already there)

1. The `baseline` job (queued in Journey A) runs in the background.
2. [`SyncService.runBaseline`](backend/src/sync/sync.service.ts) pages through
   *every* current employee and writes each into `SeenEmployee`.
3. It sets `baselineComplete = true`. It creates **zero** verifications — existing
   staff are not new hires. This is why connecting doesn't spam checks.

### Journey C — Polling & detecting a new hire

1. Every 20 minutes, BullMQ fires this company's poll job.
2. [`SyncService.runPoll`](backend/src/sync/sync.service.ts) loads the company's
   seen set, then pages through greytHR's current employees.
3. For anyone **not** in the seen set, it enqueues a *trigger* and immediately
   records them as seen (so the next poll won't re-process them).
4. The trigger runs [`BgvService.trigger`](backend/src/bgv/bgv.service.ts), which
   creates a `Verification(PENDING_CONSENT)`, generates a `consentToken`, and logs
   the consent link (in production this would be emailed).
5. If greytHR rejects our keys repeatedly (the company revoked them), the poll
   flips the connection to `BROKEN` and stops polling — and the dashboard shows a
   "reconnect" banner.

### Journey D — Consent (the candidate says yes)

1. The candidate opens `GET /consent/:token`. The backend serves a small HTML page
   greeting them by name with an **"I consent"** button.
2. Clicking it does `POST /consent/:token`.
   [`BgvService.confirmConsent`](backend/src/bgv/bgv.service.ts) records the time,
   moves the verification to `READY`, and **burns the token** so the link can't be
   reused.
3. It then calls the **BGV pipeline seam** — the hand-off point to Recrivio's real
   checking system.

---

## 9. How we keep companies' data separate (multi-tenancy)

This is the single most important safety property: **Company A must never see
Company B's data.**

- Every table row carries a `tenantId`.
- Every request that touches company data must first pass the
  [`TenantAuthGuard`](backend/src/common/tenant.guard.ts), which figures out *which
  company* is making the request and attaches its `tenantId`.
- Endpoints read that value via the
  [`@CurrentTenant()`](backend/src/common/current-tenant.decorator.ts) decorator,
  and every database query is filtered by it.
- There's an automated test
  ([`bgv.service.spec.ts`](backend/src/bgv/bgv.service.spec.ts)) that literally
  creates data for two tenants and proves tenant A's list contains none of tenant
  B's rows.

> In local development, "which company" is decided by a simple `x-tenant-id`
> header — convenient for testing, but **not secure**. In production this is
> replaced by real login (session/JWT). That swap point is a *seam* (next
> section).

---

## 10. How we keep secrets safe (encryption)

The greytHR **Client Secret** is like a password to a company's HR data. We must
never store it in plain text.

- We use **AES-256-GCM**, a standard, strong, *authenticated* encryption.
  ([`crypto.service.ts`](backend/src/crypto/crypto.service.ts))
- **"Authenticated"** means it also detects tampering: if someone alters the
  stored value, decryption *fails loudly* instead of returning garbage.
- Each encryption uses a fresh random **IV** (initialization vector), so encrypting
  the *same* secret twice produces *different* ciphertext. Stored form is
  `"iv.tag.ciphertext"` (three base64 parts joined by dots).
- The **key** itself lives *outside* the database. If someone steals only the
  database, the ciphertext is useless.
  - Where does the key come from? A
    [`KeyProvider`](backend/src/crypto/key-provider.ts) — an interface with one
    method, `getKey()`. Local dev reads it from an environment variable
    (`ENCRYPTION_KEY`). Production will read it from AWS Secrets Manager / KMS. The
    rest of the code never knows or cares which — that's the seam.
- Only the *secret* is encrypted. The domain and Client ID are just identifiers,
  stored as plain text.
- The secret is **never logged, never returned to the browser, and masked** in API
  responses.

---

## 11. How the "check every 20 minutes" part works (queues & jobs)

Because greytHR won't notify us, we poll. But we can't just run a naive timer —
that wouldn't survive restarts, wouldn't retry on failure, and wouldn't scale to
many companies. So we use a **job queue** (BullMQ, backed by Redis).

- A **queue** is a to-do list. A **job** is one task on it. A **worker** picks jobs
  up and runs them.
- There are three kinds of job here (see
  [`sync.constants.ts`](backend/src/sync/sync.constants.ts)):
  - **`baseline`** — run once per connect, to record the roster.
  - **`poll`** — a *repeatable* job, one per company, firing every 20 minutes.
  - **`trigger`** — created when a new hire is found, to make the verification.
- The [`SyncScheduler`](backend/src/sync/sync.scheduler.ts) owns adding and
  removing these jobs. Each company's poll job has a fixed name
  (`greythr-poll:{tenantId}`), which guarantees a company can **never** end up with
  two schedules.
- The [`SyncProcessor`](backend/src/sync/sync.processor.ts) is the worker: it
  receives a job and calls the right service method based on the job's name.

---

## 12. Making it reliable: retries, idempotency, restarts

Real systems fail in the middle of things. Three techniques keep this one correct:

1. **Retries with backoff.** Every job is set to try up to 5 times with increasing
   delays. A brief greytHR outage or network blip self-heals.

2. **Idempotency** (a fancy word for "doing it twice has the same effect as doing
   it once"). We never want *two* verifications for the same person. We enforce
   this at **two layers**:
   - The database has a unique `(tenantId, externalId)` rule on `Verification`. A
     duplicate insert is caught and quietly ignored.
   - The trigger job uses a fixed ID `greythr:{tenantId}:{externalId}`, so BullMQ
     won't even enqueue a second identical trigger.

3. **Restart safety (reconciliation).** When the backend starts, it doesn't blindly
   trust its memory. [`SyncScheduler.reconcile`](backend/src/sync/sync.scheduler.ts)
   looks at the database, ensures every `CONNECTED` company has exactly one poll
   schedule, and removes any leftover schedules for companies that are no longer
   connected. So restarts (and running multiple copies of the app) never lose
   schedules or create duplicates.

Together these deliver acceptance criterion 8: *"Re-polling never duplicates a
verification; restarting the service never re-triggers existing employees or loses
schedules."*

---

## 13. "Seams" — the parts intentionally left as plug-in points

A **seam** is a spot where we built a simple local version now and clearly marked
where the real production system plugs in later. They are *not* bugs or missing
work — they're deliberate boundaries, each commented in the code.

| Seam | Local version (now) | Production version (later) | Where |
|---|---|---|---|
| **Auth / tenant** | trust an `x-tenant-id` header | real session / JWT login | [`tenant.guard.ts`](backend/src/common/tenant.guard.ts) |
| **Encryption key** | read from an env var | AWS Secrets Manager / KMS | [`key-provider.ts`](backend/src/crypto/key-provider.ts) |
| **greytHR token contract** | a best-guess request shape | confirmed against greytHR's official docs | [`greythr.client.ts`](backend/src/greythr/greythr.client.ts) (`requestToken`) |
| **BGV pipeline** | log a message | enqueue to the real checking pipeline | [`bgv.service.ts`](backend/src/bgv/bgv.service.ts) (`handOffToBgvPipeline`) |
| **Consent email** | log the link | send a real email | [`bgv.service.ts`](backend/src/bgv/bgv.service.ts) (`trigger`) |

> **One honest caveat:** the *exact* shape of greytHR's token request (and some
> employee field names) still needs confirming against greytHR's official Postman
> collection / Swagger. Everything that depends on it is deliberately isolated to
> one method and a few `// confirm` comments, so correcting it later touches
> nothing else.

---

## 14. Run it yourself, step by step

You need **Node.js 20+** and **Docker**. (Full details in the
[`README.md`](README.md).)

```bash
# 1. From the repo root, start the two databases:
docker compose up -d

# 2. Backend:
cd backend
npm install
cp .env.example .env
# generate a real 32-byte key and paste it as ENCRYPTION_KEY in backend/.env:
node -e "console.log('base64:'+require('crypto').randomBytes(32).toString('base64'))"
npx prisma migrate deploy      # create the tables
npm run prisma:generate        # generate the Prisma client
npm run start:dev              # backend on http://localhost:3000

# 3. Frontend (in a second terminal):
cd frontend
npm install
cp .env.example .env
npm run dev                    # dashboard on http://localhost:3001
```

Then open **http://localhost:3001/integrations/greythr**.

**Quick things you can verify without real greytHR keys:**

```bash
# The app is alive:
curl localhost:3000/health                       # {"status":"ok"}

# Bad keys → a precise, machine-readable error, and nothing is saved:
curl -s -X POST -H "x-tenant-id: acme" -H "content-type: application/json" \
  -d '{"domain":"acme.greythr.com","clientId":"bad","clientSecret":"bad"}' \
  localhost:3000/integrations/greythr/connect

# Run the automated tests (crypto + tenant isolation):
cd backend && npx jest
```

---

## 15. How to find your way around the code

A good reading order if you want to *understand* the codebase:

1. [`prisma/schema.prisma`](backend/prisma/schema.prisma) — learn the data shape
   first; everything else refers to it.
2. [`src/main.ts`](backend/src/main.ts) and
   [`src/app.module.ts`](backend/src/app.module.ts) — how the app boots and what
   modules exist.
3. [`src/crypto/`](backend/src/crypto/) — small and self-contained; a gentle first
   read.
4. [`src/greythr/connection.service.ts`](backend/src/greythr/connection.service.ts)
   — the connect/verify/encrypt/save flow (Journey A).
5. [`src/sync/`](backend/src/sync/) — the polling engine (Journeys B and C).
6. [`src/bgv/`](backend/src/bgv/) — verifications and the consent page (Journey D).
7. [`frontend/app/integrations/greythr/`](frontend/app/integrations/greythr/) —
   the dashboard the admin sees.

**A tip for reading NestJS code:** when a service needs another service, it lists
it in its `constructor(...)`. That's Nest handing you a ready-made instance
("dependency injection"). You rarely see things created with `new` — you just
*ask* for them.

**Following a request end-to-end:** start at a `*.controller.ts` (the URL is in the
`@Controller(...)` and `@Get/@Post(...)` decorators), see which service method it
calls, then read that method.

---

## 16. Frequently asked "wait, why?" questions

**Why poll every 20 minutes instead of instantly?**
Because greytHR has no webhooks — it can't tell us the moment someone is hired. So
the *latency* (delay) is at most the poll interval. 20 minutes is a reasonable
default; it's configurable via `POLL_INTERVAL_MS`.

**Why take a baseline at all — why not just process everyone?**
Without a baseline, the *first* poll would treat the entire existing staff as "new
hires" and launch checks on everyone. The baseline records them as already-seen so
only genuinely *new* people trigger checks.

**Why is there a separate `trigger` job instead of creating the verification right
in the poll?**
Two reasons: reliability (each trigger retries independently if it fails) and
idempotency (BullMQ dedupes triggers by their fixed job ID, so a hiccup can't cause
duplicates).

**Why encrypt only the secret and not the domain or Client ID?**
The domain and Client ID are just *identifiers* — not sensitive on their own. The
secret is the actual credential (like a password), so it's the thing that must be
protected. Encrypting less also keeps the system simpler and lookups faster.

**Why is the consent page plain HTML from the backend instead of a nice React
page?**
It's public (no login), it's a single page with one button, and it must stay
completely separate from the company's authenticated dashboard. Plain
server-rendered HTML is the simplest, most self-contained, and safest way to do
that.

**What happens if a candidate clicks the consent link twice?**
The first click records consent and *burns* the token. The second click finds no
valid token and shows an "already recorded / not valid" message. The link is
single-use and also expires after a set time.

**What does "the connection is BROKEN" mean?**
It means greytHR started rejecting the stored keys (usually because the company
rotated or revoked them). The system stops polling that company and the dashboard
shows a "reconnect" prompt so the admin can paste fresh keys.

---

### You're done!

If you read this far, you now understand the *problem*, the *shape* of the
solution, and *where* each responsibility lives in the code. From here, open the
files in the reading order above and the code should feel familiar. Welcome aboard.
