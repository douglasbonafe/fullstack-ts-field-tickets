import request from "supertest";
import type { Express } from "express";
import { createApp } from "../../src/app.js";
import { createDb, type DbHandle } from "../../src/db/client.js";
import { migrate, truncateAll } from "../../src/db/migrate.js";
import { createLogger } from "../../src/logger.js";
import { DEMO_USER, seedDemoUser } from "../../src/seed.js";
import { FakeProvider } from "../../src/triage/fake-provider.js";
import type { LlmProvider } from "../../src/triage/provider.js";
import type { FakeMode } from "../../src/config.js";

export const JWT_SECRET = "integration-test-secret-integration-test";

/**
 * Real HTTP stack (Express + Kysely + Postgres SQL) on an in-memory PGlite
 * database, or on real Postgres when TEST_DATABASE_URL is set (used by the
 * optional CI job). Only the LLM is faked.
 */
export interface TestEnv {
  app: Express;
  handle: DbHandle;
  /** The fake LLM currently behind the app. Replace it with `useFake()`. */
  provider: FakeProvider;
  token: string;
  /** Swap in a fake with a new failure script (no app/db restart). */
  useFake(script: FakeMode[], latencyMs?: number): FakeProvider;
  /** Empty every table and re-seed the demo user (its id stays 1, so the token stays valid). */
  reset(): Promise<void>;
  close(): Promise<void>;
}

export async function createTestEnv(opts: { script?: FakeMode[]; latencyMs?: number } = {}): Promise<TestEnv> {
  const handle = await createDb({ databaseUrl: process.env.TEST_DATABASE_URL });
  await migrate(handle.db);
  await truncateAll(handle.db);
  await seedDemoUser(handle.db);
  let current = new FakeProvider({ script: opts.script ?? ["ok"], latencyMs: opts.latencyMs ?? 0 });
  const provider: LlmProvider = {
    get name() {
      return current.name;
    },
    get model() {
      return current.model;
    },
    complete: (req, o) => current.complete(req, o),
  };
  const app = createApp({
    db: handle.db,
    provider,
    logger: createLogger("silent"),
    jwtSecret: JWT_SECRET,
    reliability: { timeoutMs: 200, backoffBaseMs: 1, backoffMaxMs: 5 },
  });
  const res = await request(app).post("/api/auth/login").send({ email: DEMO_USER.email, password: DEMO_USER.password });
  return {
    app,
    handle,
    get provider() {
      return current;
    },
    token: res.body.token as string,
    useFake(script, latencyMs = 0) {
      current = new FakeProvider({ script, latencyMs });
      return current;
    },
    async reset() {
      await truncateAll(handle.db);
      await seedDemoUser(handle.db);
    },
    close: () => handle.close(),
  };
}

export function api(env: TestEnv) {
  const auth = { Authorization: `Bearer ${env.token}` };
  return {
    get: (path: string) => request(env.app).get(path).set(auth),
    post: (path: string, body?: object) => request(env.app).post(path).set(auth).send(body),
    patch: (path: string, body: object) => request(env.app).patch(path).set(auth).send(body),
  };
}

export async function createTicket(env: TestEnv, title = "Checkout outage", description = "Customers get a 500 error at checkout.") {
  const res = await api(env).post("/api/tickets", { title, description });
  if (res.status !== 201) throw new Error(`createTicket failed: ${res.status} ${JSON.stringify(res.body)}`);
  return res.body as { id: number };
}
