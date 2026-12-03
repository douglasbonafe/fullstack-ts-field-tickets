import { sql, type Kysely } from "kysely";
import type { Database } from "./schema.js";

/**
 * Plain, idempotent Postgres DDL. The same statements run on PGlite (tests,
 * local dev) and on a real Postgres server (DATABASE_URL).
 */
const STATEMENTS = [
  `CREATE TABLE IF NOT EXISTS users (
     id            serial PRIMARY KEY,
     email         text NOT NULL UNIQUE,
     name          text NOT NULL,
     password_hash text NOT NULL,
     created_at    timestamptz NOT NULL DEFAULT now()
   )`,
  `CREATE TABLE IF NOT EXISTS tickets (
     id          serial PRIMARY KEY,
     title       text NOT NULL,
     description text NOT NULL,
     status      text NOT NULL DEFAULT 'open'
                 CHECK (status IN ('open','in_progress','resolved','closed')),
     priority    text CHECK (priority IN ('low','medium','high','urgent')),
     category    text CHECK (category IN ('bug','billing','account','feature_request','question')),
     created_by  integer NOT NULL REFERENCES users(id),
     created_at  timestamptz NOT NULL DEFAULT now(),
     updated_at  timestamptz NOT NULL DEFAULT now()
   )`,
  `CREATE INDEX IF NOT EXISTS tickets_status_created_idx ON tickets (status, created_at DESC)`,
  `CREATE TABLE IF NOT EXISTS comments (
     id         serial PRIMARY KEY,
     ticket_id  integer NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
     author_id  integer NOT NULL REFERENCES users(id),
     body       text NOT NULL,
     created_at timestamptz NOT NULL DEFAULT now()
   )`,
  `CREATE TABLE IF NOT EXISTS triage_runs (
     id              serial PRIMARY KEY,
     ticket_id       integer NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
     idempotency_key text NOT NULL UNIQUE,
     status          text NOT NULL CHECK (status IN ('running','succeeded','failed')),
     prompt_version  text NOT NULL,
     provider        text NOT NULL,
     model           text NOT NULL,
     input           jsonb NOT NULL,
     attempts        jsonb NOT NULL DEFAULT '[]'::jsonb,
     repaired        boolean NOT NULL DEFAULT false,
     raw_output      text,
     result          jsonb,
     failure_kind    text,
     error_message   text,
     latency_ms      integer,
     created_by      integer NOT NULL REFERENCES users(id),
     created_at      timestamptz NOT NULL DEFAULT now(),
     completed_at    timestamptz
   )`,
  `CREATE INDEX IF NOT EXISTS triage_runs_ticket_idx ON triage_runs (ticket_id, created_at DESC)`,
];

export async function migrate(db: Kysely<Database>): Promise<void> {
  for (const stmt of STATEMENTS) {
    await sql.raw(stmt).execute(db);
  }
}

/** Test helper: wipe all rows and reset id sequences. */
export async function truncateAll(db: Kysely<Database>): Promise<void> {
  await sql`TRUNCATE triage_runs, comments, tickets, users RESTART IDENTITY CASCADE`.execute(db);
}
