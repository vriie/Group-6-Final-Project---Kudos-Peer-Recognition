# Kudos — Workplace Peer Recognition Platform

Full-stack implementation of the COSC 3506 proposal *Workplace Peer Recognition Platform*: employees recognize
colleagues against **their company's own values**, earn points, and redeem them for **HR-defined rewards**;
managers and HR get a dashboard with CSV export.

```
React + TypeScript client  ──HTTPS/JSON──▶  REST API (Node, TypeScript)  ──▶  SQL database
 (feed, composer, rewards,                  ├─ Auth & Roles                    (every row carries company_id)
  dashboard, admin)                         ├─ Recognition Service        ──▶  Email outbox ──SMTP──▶ users
                                            ├─ Rewards Service
                                            ├─ Analytics Service
                                            └─ Notification Service
```

## Quick start

Requires **Node 22.18+** (runs TypeScript directly and uses the built-in `node:sqlite`).

```bash
npm install            # react, react-dom, zod, esbuild, typescript (+ type packages)
npm run build          # bundles the React client into web/dist
npm run seed           # optional demo company with ~120 recognitions
npm start              # http://localhost:3000
```

Demo accounts after `npm run seed` (password `demo1234`):

| Role | Login |
|---|---|
| HR Admin | `hr@northwind.test` |
| Manager (Engineering) | `manager@northwind.test` |
| Employee | `priya@northwind.test` |

Or click **Set up a company** on the sign-in page to start from scratch; the Admin → Setup tab has a one-click starter set
of values, badges and rewards. Copy `.env.example` to `.env` to configure port, database file, `JWT_SECRET` and SMTP.
Without `SMTP_HOST`, emails are logged to the console and kept in the `email_outbox` table.

Other commands: `npm test` (tests + coverage), `npm run typecheck`, `npm run loadtest`, `npm run dev` (auto-restart).
Docker: `JWT_SECRET=$(openssl rand -hex 32) docker compose up --build`.

## Requirements traceability

| Req | Where it is implemented | Verified by |
|---|---|---|
| **FR1** Auth + roles (Employee / Manager / HR Admin) | `server/routes/auth.ts`, `server/http.ts` (per-route `roles`), scrypt hashing + signed expiring tokens | `tests/api.test.ts` › *FR1 auth and roles* |
| **FR2** HR configures values, badges, points, allowances | `server/routes/config.ts`, Admin screens (`web/src/pages/Admin.tsx`) | › *FR2 configuration* |
| **FR3** Send recognition: message, value, visibility | `POST /api/recognitions`, inline composer on the Feed | › *FR3/FR4/FR7* |
| **FR4** Public company feed with reactions + comments | `GET /api/feed`, reactions/comments endpoints | › same suite |
| **FR5** Points + HR-managed rewards catalogue and redemption | `server/routes/rewards.ts` (ledger, stock, approve/decline + refund) | › *FR5 points and rewards* |
| **FR6** Dashboard by value / team / period + CSV export | `server/routes/analytics.ts`, `Dashboard.tsx` | › *FR6 analytics…* |
| **FR7** Email on recognition received / reward decision | `server/mail.ts` (outbox, retries, SMTP client) | › *FR3/FR4/FR7*, `tests/mail.test.ts` |
| **NFR1** < 2 s with 100 concurrent users | indexed queries, async password hashing | `npm run loadtest` — p95 ≈ 1.4 s with load generator and server sharing one process; zero errors |
| **NFR2** HTTPS, hashed passwords, RBAC, private visibility | scrypt; HSTS + security headers; private items return 404 to others; CSV omits private text | › private-visibility, CSV tests |
| **NFR3** First recognition within 1 minute, no training | one screen: pick person → pick value → type → send | E2E run: **3 clicks** from the home page |
| **Obj. 1** ≤ 3 clicks / < 30 s | person chip → value chip → Send (message typed in between) | E2E run |
| **Obj. 2** HR config with no code, set up < 15 min | Setup checklist, starter set, CSV bulk import of people | manual |

## Design decisions (where the proposal was open)

- **Points.** A badge carries its point value; a recognition with no badge is worth the company's *default points*.
  Points are deducted from the sender's **monthly allowance** (resets on the 1st, UTC) and credited to the recipient's
  balance via an append-only **ledger**. The allowance check runs inside the DB transaction, so concurrent sends can't overspend.
- **Redemption.** Points are reserved immediately; HR approves (employee is emailed) or declines (points and stock are refunded).
- **Privacy.** Private recognition is visible only to sender and recipient (everyone else gets a 404, not a 403). Dashboards
  and CSV include private recognition in *counts* but never show its text. Reactions/comments exist only on public posts.
- **Manager scope.** Managers see recognition where sender or recipient is on their own team; HR sees the whole company.
- **Multi-tenancy.** Every row carries `company_id`; every query filters by the signed-in user's company (tests cover cross-tenant attempts).
- **Retire, don't delete.** Values, badges and rewards are deactivated so history stays intact.
- **CSV safety.** Cells beginning with `= + - @` are neutralised to prevent spreadsheet formula injection.
- **Login.** Failed attempts are rate-limited (8 per 5 min per IP+email); unknown emails cost the same time as wrong passwords.

## Deviations from the proposal's stack — please read

The development sandbox had **no network access to npm**, so Express, `pg`, Jest, Supertest and Vite could not be
installed. Everything was built and tested on what was available, keeping the proposed architecture:

| Proposal | This repo | Notes |
|---|---|---|
| Express | Small router on Node's `http` (`server/http.ts`) | Same REST/JSON modules; handlers are plain functions. |
| PostgreSQL | **SQLite** via Node's built-in `node:sqlite` | All SQL goes through `server/db.ts` (`get/all/run/tx`). Porting to `pg` means rewriting that file's internals and making the handlers `await` (and a couple of SQLite-specific bits: `INSERT OR IGNORE`, `strftime`, `AUTOINCREMENT`). Transactions + `company_id` scoping are already in place. |
| Jest + Supertest | `node:test` + `fetch` against a real server on a random port | Same style (HTTP-level integration tests); coverage via `--experimental-test-coverage`. |
| Vite | esbuild (`scripts/build.mjs`) | |
| k6 | `npm run loadtest` (Node) and `scripts/k6-load.js` | Both included. |
| AWS | Dockerfile + compose | Runs anywhere a container runs; put it behind an HTTPS load balancer / reverse proxy (TLS terminates there; the app sends HSTS in production). |

SMTP uses a minimal built-in client (implicit TLS on port 465, or a trusted relay on 25/587 without STARTTLS). For
providers requiring STARTTLS, swap in `nodemailer` behind the `Transport` interface in `server/mail.ts` (one class).

## Test results at hand-off

- `npm test`: 29 tests, all passing; ~95% line coverage of `server/` (target in proposal: 70% of the service layer).
- `npm run loadtest`: 100 concurrent users, 2,600+ requests, 0 errors, p95 page-load API ≈ 1.4 s (< 2 s target).
- Browser E2E (Playwright, run during development): sign-in, 3-click recognition, reactions/comments, rewards, role-based
  navigation, dashboard + CSV download, admin editing, new-company setup, mobile layout — no console errors.
- **Not done here:** the usability study (5–8 users, SUS ≥ 70) from the evaluation plan needs real participants, and the
  React client was bundled and exercised in a browser but not type-checked under `@types/react` (not installable offline) —
  `npm run typecheck` will do so once dependencies are installed.

## API summary

All routes are under `/api`, JSON in/out, `Authorization: Bearer <token>` except the two auth routes.

| Area | Routes |
|---|---|
| Auth | `POST /auth/register-company`, `POST /auth/login`, `GET /me`, `POST /me/password` |
| People | `GET/POST /users`, `PATCH /users/:id`, `POST /users/import`, `GET/POST /teams` (HR for writes) |
| Config (HR for writes) | `GET/POST/PATCH /values`, `/badges`; `PUT /settings`; `POST /admin/starter-pack` |
| Recognition | `POST /recognitions`, `GET /feed?scope=company\|mine&before=`, `POST /recognitions/:id/reactions`, `POST /recognitions/:id/comments` |
| Rewards | `GET /points`, `GET/POST/PATCH /rewards`, `POST /rewards/:id/redeem`, `GET /redemptions[?scope=all&status=]`, `PATCH /redemptions/:id` |
| Analytics (manager, HR) | `GET /analytics?from=&to=&period=day\|week\|month`, `GET /analytics/export.csv` |

## Layout

```
server/            db.ts · http.ts (router, validation) · security.ts · mail.ts · points.ts · app.ts · index.ts
server/routes/     auth.ts · config.ts · recognition.ts · rewards.ts · analytics.ts
web/src/           main.tsx · App.tsx · api.ts · ui.tsx · styles.css · pages/{Auth,Feed,Rewards,Dashboard,Admin}.tsx
tests/             api.test.ts · mail.test.ts · helpers.ts
scripts/           build.mjs · seed.ts · loadtest.ts · k6-load.js
```
#   G r o u p - 6 - F i n a l - P r o j e c t - - - K u d o s - P e e r - R e c o g n i t i o n  
 