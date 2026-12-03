# Field Tickets

A small full-stack TypeScript support-ticket app with one LLM feature, "suggest triage", built so that it keeps working when the model does not: a call times out, the JSON comes back broken, or the model skips the tool call.

Author: Douglas S. Bonafe

## The problem

LLM features tend to fail in production for boring reasons: a call hangs, the JSON is truncated, a field has a value the code does not expect, the model answers in prose instead of calling the tool, or a client retry writes the same result twice. This repo shows one way to handle each of those, with a test for each, inside an ordinary React + Node + Postgres app.

## What the repo shows

- Strict TypeScript across a small npm-workspaces monorepo: one shared package of zod schemas used by the web form, the API validation and the LLM output check.
- A REST API (Express 5, Kysely, Postgres SQL) with JWT auth, pagination and filters, comments, and a single error shape for every non-2xx response.
- A React app (Vite, TanStack Query, React Router) with loading and error states, form validation, and accessible markup (labels, `aria-invalid`, `aria-describedby`, `role="alert"`/`status`).
- An LLM reliability layer: timeout, exponential backoff with jitter, one repair retry with the validator's error fed back, a loud failure with the full trace, and an idempotency key so a retry never runs the model or writes a row twice.
- Tests written with the feature: unit, API integration over HTTP and real SQL, and Playwright E2E. CI runs all of them with no secrets.

## Architecture

```
 Browser (React + TanStack Query)                 apps/web
   |  fetch /api/*  (Bearer JWT, Idempotency-Key on POST /triage)
   v
 Express 5 API                                     apps/api
   |-- routes/auth.ts      login, /me  (scrypt hashes, HS256 JWT via jose)
   |-- routes/tickets.ts   list/create/get/patch, comments, triage, triage-runs
   |-- http/errors.ts      every error -> { error: { code, message, details? } }
   |-- triage/service.ts   idempotency (UNIQUE key) + persistence of the trace
   |     `-- triage/reliability.ts   timeout, backoff, validate, repair, fail loudly
   |            `-- LlmProvider ---- FakeProvider (default, offline, scripted failures)
   |                            `--- AnthropicProvider (opt-in, claude-sonnet-5-5)
   v
 Kysely + PostgresDialect
   |-- PGlite (Postgres compiled to WASM, in memory)   default for dev, tests, CI
   `-- pg.Pool -> real Postgres                        when DATABASE_URL is set

 packages/shared: zod schemas + response types used by both sides
```

Tables: `users`, `tickets`, `comments`, `triage_runs` (one row per triage run, holding the trace).

## Quick start

Needs Node 22+. No database server, no API key.

```bash
npm install
npm run dev:api    # terminal 1: API on http://127.0.0.1:3001 (in-memory PGlite, fake LLM)
npm run dev:web    # terminal 2: web on http://localhost:5173
```

Sign in with `demo@example.com` / `demo-password`, create a ticket, open it, and click **Suggest triage**.

To see the failure handling in the UI, restart the API with a failure script (the last mode repeats):

```bash
FAKE_LLM_SCRIPT=malformed_json,ok npm run dev:api                 # repaired on the second attempt
FAKE_LLM_SCRIPT=schema_mismatch npm run dev:api                   # fails loudly after one repair
FAKE_LLM_SCRIPT=timeout TRIAGE_TIMEOUT_MS=1000 npm run dev:api    # three timeouts, then a loud failure
```

Run everything CI runs:

```bash
npx playwright install chromium   # once
npm run check                     # typecheck + lint + unit + integration + e2e
```

### Using real Postgres

```bash
DATABASE_URL=postgres://user:pass@localhost:5432/field_tickets npm run dev:api
TEST_DATABASE_URL=postgres://user:pass@localhost:5432/field_tickets_test npm run test:integration
```

The schema is created on startup with idempotent `CREATE TABLE IF NOT EXISTS` statements (`apps/api/src/db/migrate.ts`). `PGLITE_DATA_DIR=.data/pglite` keeps PGlite data on disk between restarts. Warning: the integration suite truncates every table in the database it is given.

### Using the Anthropic API

```bash
LLM_PROVIDER=anthropic ANTHROPIC_API_KEY=sk-ant-... npm run dev:api   # model defaults to claude-sonnet-5-5
```

See `.env.example` for every setting.

## API

| Method | Path | Notes |
|---|---|---|
| POST | `/api/auth/login` | `{ email, password }` -> `{ token, user }` |
| GET | `/api/auth/me` | current user |
| GET | `/api/tickets?status=&q=&page=&pageSize=` | newest first, `{ items, page, pageSize, total }` |
| POST | `/api/tickets` | `{ title, description }` |
| GET | `/api/tickets/:id` | ticket + comments |
| PATCH | `/api/tickets/:id` | any of `{ status, priority, category }` |
| POST | `/api/tickets/:id/comments` | `{ body }` |
| POST | `/api/tickets/:id/triage` | header `Idempotency-Key` required; 201 new run, 200 replay, 409 in progress, 422 key reused for another ticket, 502 `TRIAGE_FAILED` |
| GET | `/api/tickets/:id/triage-runs` | run history with traces |

Every error response has this body:

```json
{ "error": { "code": "VALIDATION_ERROR", "message": "Request validation failed",
             "details": [{ "path": "title", "message": "Title must be at least 5 characters" }] } }
```

## LLM reliability

The feature returns `{ category, priority, summary }` for a ticket. The model must deliver it as arguments to a single `record_triage` tool call. The flow is in `apps/api/src/triage/reliability.ts`.

1. **Timeout.** Each provider call runs under an `AbortController` and is also raced against a timer, so a provider that ignores the abort signal still cannot hang the request (`TRIAGE_TIMEOUT_MS`, default 8000).
2. **Transport retries.** Timeouts, 429/5xx and network errors are retried with the same prompt, with exponential backoff and jitter (`base * 2^n`, capped, randomised between half and all of that value). Default: 2 retries. A 401, a 400, a refusal, or an unknown exception from the adapter is not retried.
3. **Validation.** The tool arguments are parsed as JSON and checked against the strict zod schema `TriageSuggestion` from `packages/shared`. Unknown keys, wrong enum values and short summaries are rejected. No tool call, or a call to another tool, counts as a tool-call error.
4. **One repair.** If validation fails, the model gets its own output back plus the validator's message, and one more attempt, with no backoff. The repair budget is separate from the transport budget.
5. **Loud failure.** If the repair also fails, or the transport budget runs out, the API answers `502 TRIAGE_FAILED` with the run (attempts, failure kind) in `details`. The UI shows it as an alert. A failed run never changes the ticket, and a suggestion is only applied when the agent clicks **Apply suggestion**.
6. **Trace.** Every run is stored in `triage_runs`: prompt version, provider, model, input, every attempt (kind, outcome, latency, raw output, error), final raw output, result, failure kind, total latency. One JSON log line per run goes to stdout, without the ticket text.
7. **Idempotency.** The client sends an `Idempotency-Key` per click (and reuses it if it retries after a network error). A `UNIQUE` constraint on `triage_runs.idempotency_key` acts as the lock: the first request inserts a `running` row and calls the model. A concurrent request with the same key gets `409`, and a later one gets the stored result (`200`, `replayed: true`). A failed run is replayed as a failure too, so a fresh attempt needs a new key.

The ticket text goes into the prompt inside `<ticket>` tags, and the system prompt tells the model to treat it as data.

The live adapter (`anthropic-provider.ts`) turns off the SDK's own retries (`maxRetries: 0`), so the counts in the trace match what really happened. It sends a `strict` tool with `tool_choice: auto`, because Claude Sonnet 5.5 rejects a forced `tool_choice`. That means the model can skip the tool, and that case goes through the same repair path. It also turns on the API's server-side refusal fallback.

Real log line, from `PORT=3999 FAKE_LLM_LATENCY_MS=0 FAKE_LLM_SCRIPT=malformed_json,ok npx tsx src/server.ts` (in `apps/api`) followed by one triage request:

```
{"ts":"2026-12-03T18:48:26.511Z","level":"info","msg":"triage_run","runId":1,"ticketId":1,"promptVersion":"triage-v1","provider":"fake","model":"fake-triage-1","outcome":"succeeded","failureKind":null,"repaired":true,"attempts":[{"n":1,"kind":"initial","outcome":"invalid_json","latencyMs":4},{"n":2,"kind":"repair","outcome":"ok","latencyMs":2}],"latencyMs":6}
```

## Tests

| Layer | Command | What it checks |
|---|---|---|
| Unit, API | `npm run test:unit -w @ft/api` | Reliability layer driven through the fake provider: happy path and trace contents; timeout then success; every retry timing out (backoff 100 ms, then 200 ms); 503 retried; 401 and unknown exceptions not retried; a provider that ignores abort still times out; malformed JSON, schema mismatch, no tool call and wrong tool each repaired once; failed repair gives `invalid_output` or `tool_call_error`; separate transport and repair budgets; strict schema rejects extra keys; backoff math. Anthropic adapter against a stubbed `fetch`: request shape (strict tool, `tool_choice: auto`, fallback beta), tool_use mapping, text-only answer, HTTP status to retryable mapping with SDK retries off, refusal. Fake provider rules, password hashing, JWT, config parsing. |
| Unit, web | `npm run test:unit -w @ft/web` | Create form: shared-schema errors with `aria-invalid` and accessible descriptions, no request sent; trimmed POST body; server field errors mapped to fields; other server errors shown as an alert. Triage panel: renders the structured suggestion; sends an `Idempotency-Key`; reuses the key on a network retry; new key per click; `TRIAGE_FAILED` shown as an alert with no Apply button. API client error parsing. |
| Integration | `npm run test:integration` | Real Express app over HTTP (supertest) with real SQL on in-memory PGlite, only the LLM faked. Auth (login, wrong password, validation, protected routes, `/me`); invalid JSON and unknown routes keep the error shape; create/list/paginate/filter/search (LIKE wildcards escaped); patch validation; 404s; comments. Triage: trace persisted; key required; replay gives the same run with one model call and one row; three concurrent requests with one key give one model call and one row; key reuse across tickets is 422; repair and timeout recovery recorded; four failure modes give 502 with the trace, leave the ticket untouched, and replay without calling the model; run history order. |
| E2E | `npm run test:e2e` | Playwright, headless Chromium, real API + Vite dev server: login, create ticket, suggest triage (loading state, then result), apply, change status, reload, status persists, run in history, list filter. Also the invalid-form and wrong-password paths. |

Output of `npm run check` on the author's machine (WSL2, Node 22.23.5), filtered with `grep -E "^> @ft|Test Files|      Tests|passed \("` (typecheck lines dropped), otherwise verbatim:

```
> @ft/api@0.1.0 test:unit
 Test Files  4 passed (4)
      Tests  39 passed (39)
> @ft/web@0.1.0 test:unit
 Test Files  3 passed (3)
      Tests  11 passed (11)
> @ft/api@0.1.0 test:integration
 Test Files  3 passed (3)
      Tests  27 passed (27)
  3 passed (12.7s)
```

The last line is Playwright (3 E2E tests). Typecheck and lint exit with code 0 and print no findings.

## What is simulated

- **The LLM, by default.** `FakeProvider` (`apps/api/src/triage/fake-provider.ts`) picks category and priority with keyword rules and builds the summary from the title and first sentence. Its failure modes (`timeout`, `malformed_json`, `schema_mismatch`, `no_tool_call`, `wrong_tool`, `error_503`, `error_401`) are scripted, so they show the reliability layer working but not how often a real model fails.
- **The Anthropic API in tests.** The adapter test replaces `fetch` with a stub returning hand-written responses. No test calls the live API.
- **Postgres, by default.** PGlite is real Postgres compiled to WASM and runs in-process. The `pg.Pool` path was also run locally against `pglite-server` (PGlite behind the Postgres wire protocol, from `@electric-sql/pglite-socket`, not a repo dependency): 27/27 integration tests passed. The CI job `integration-postgres` runs the same suite against a `postgres:17` container. The author has not run that job.
- **Users and data.** One seeded demo user. All tickets are created by the tests or by you.

## Honest limits

- The live Anthropic path has not been run against the real API from this repo (no key was used). Only its request shape and response mapping are tested, with a stub.
- No OpenAI adapter. The provider interface is small (`LlmProvider` in `triage/provider.ts`), but only the fake and Anthropic adapters exist.
- A `running` row whose process dies stays `running`, and its key stays blocked (409). A real deployment needs a lease or a timeout sweep.
- A failed run is replayed as a failure for the same key, so the UI makes a new key for each click. That is a design choice, not the only option.
- PGlite is a single connection, so the app avoids interactive transactions and relies on the `UNIQUE` constraint instead. With real Postgres, the same code runs over a pool.
- Auth is minimal: one HS256 JWT in `sessionStorage`, no refresh tokens, no roles, no sign-up, no rate limiting. Every signed-in user sees every ticket.
- Migrations are idempotent DDL run at startup, not versioned migrations.
- The fake provider's keyword rules are a test fixture, not a triage model. No claim is made about triage accuracy.

## License

MIT, see `LICENSE`.
