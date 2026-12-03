import { PGlite } from "@electric-sql/pglite";
import { Kysely, PostgresDialect, type PostgresPool } from "kysely";
import pg from "pg";
import type { Database } from "./schema.js";

export interface DbHandle {
  db: Kysely<Database>;
  kind: "pglite" | "postgres";
  close(): Promise<void>;
}

/**
 * Adapts a PGlite instance to the small `pg.Pool` surface Kysely's
 * PostgresDialect uses (connect -> query/release). This keeps one dialect and
 * one set of queries for both PGlite and real Postgres.
 *
 * PGlite is a single connection, so this adapter is not safe for interactive
 * transactions shared across concurrent requests. The app does not use them:
 * idempotency relies on a UNIQUE constraint instead.
 */
export function pglitePool(pglite: PGlite): PostgresPool {
  const client = {
    async query(sqlText: string, params: readonly unknown[]) {
      const res = await pglite.query(sqlText, params as unknown[]);
      const command = sqlText.trimStart().split(/\s+/, 1)[0]?.toUpperCase() ?? "";
      return { command, rowCount: res.affectedRows ?? res.rows.length, rows: res.rows };
    },
    release() {},
  };
  return {
    connect: async () => client,
    end: async () => {
      await pglite.close();
    },
  } as unknown as PostgresPool;
}

export async function createDb(opts: { databaseUrl?: string | undefined; pgliteDataDir?: string | undefined }): Promise<DbHandle> {
  if (opts.databaseUrl) {
    const pool = new pg.Pool({ connectionString: opts.databaseUrl, max: 10 });
    const db = new Kysely<Database>({ dialect: new PostgresDialect({ pool }) });
    return { db, kind: "postgres", close: () => db.destroy() };
  }
  const pglite = opts.pgliteDataDir ? new PGlite(opts.pgliteDataDir) : new PGlite();
  await pglite.waitReady;
  const db = new Kysely<Database>({ dialect: new PostgresDialect({ pool: pglitePool(pglite) }) });
  return { db, kind: "pglite", close: () => db.destroy() };
}
