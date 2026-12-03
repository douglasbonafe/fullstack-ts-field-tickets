import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { api, createTestEnv, createTicket, type TestEnv } from "./helpers.js";
import type { FakeMode } from "../../src/config.js";

// One database for the file; each test starts from empty tables and a fresh fake.
let shared: TestEnv;
beforeAll(async () => {
  shared = await createTestEnv();
});
afterAll(() => shared.close());

async function setup(script: FakeMode[], latencyMs = 0) {
  await shared.reset();
  shared.useFake(script, latencyMs);
  const ticket = await createTicket(shared);
  return { env: shared, ticket, client: api(shared) };
}

const triage = (client: ReturnType<typeof api>, ticketId: number, key?: string) => {
  const r = client.post(`/api/tickets/${ticketId}/triage`);
  return key ? r.set("Idempotency-Key", key) : r;
};

async function runCount(e: TestEnv) {
  const rows = await e.handle.db.selectFrom("triage_runs").selectAll().execute();
  return rows.length;
}

describe("POST /api/tickets/:id/triage", () => {
  it("returns a structured suggestion and persists the trace", async () => {
    const { env, ticket, client } = await setup(["ok"]);
    const res = await triage(client, ticket.id, "key-happy-0001");
    expect(res.status).toBe(201);
    expect(res.body.replayed).toBe(false);
    expect(res.body.run).toMatchObject({
      ticketId: ticket.id,
      status: "succeeded",
      promptVersion: "triage-v1",
      provider: "fake",
      model: "fake-triage-1",
      repaired: false,
      failureKind: null,
      result: { category: "bug", priority: "urgent" },
    });
    const row = await env.handle.db.selectFrom("triage_runs").selectAll().executeTakeFirstOrThrow();
    expect(row.input).toMatchObject({ ticketId: ticket.id, title: "Checkout outage" });
    expect(row.raw_output).toContain('"priority":"urgent"');
    expect(row.latency_ms).toBeGreaterThanOrEqual(0);
    expect(row.completed_at).not.toBeNull();
  });

  it("requires a well-formed Idempotency-Key", async () => {
    const { ticket, client } = await setup(["ok"]);
    const missing = await triage(client, ticket.id);
    expect(missing.status).toBe(400);
    expect(missing.body.error.details[0].path).toBe("idempotency-key");
    expect((await triage(client, ticket.id, "short")).status).toBe(400);
  });

  it("replays a retried request: one model call, one row, same run", async () => {
    const { env, ticket, client } = await setup(["ok"]);
    const first = await triage(client, ticket.id, "key-replay-0001");
    const second = await triage(client, ticket.id, "key-replay-0001");
    expect(second.status).toBe(200);
    expect(second.body.replayed).toBe(true);
    expect(second.body.run).toEqual(first.body.run);
    expect(env.provider.calls).toHaveLength(1);
    expect(await runCount(env)).toBe(1);
  });

  it("never writes twice under concurrent requests with the same key", async () => {
    const { env, ticket, client } = await setup(["ok"], 100);
    const results = await Promise.all([1, 2, 3].map(() => triage(client, ticket.id, "key-concurrent-01")));
    const statuses = results.map((r) => r.status).sort();
    expect(statuses.filter((s) => s === 201)).toHaveLength(1);
    expect(statuses.every((s) => s === 201 || s === 409 || s === 200)).toBe(true);
    const inProgress = results.find((r) => r.status === 409);
    if (inProgress) expect(inProgress.body.error.code).toBe("TRIAGE_IN_PROGRESS");
    expect(env.provider.calls).toHaveLength(1);
    expect(await runCount(env)).toBe(1);
  });

  it("rejects reusing a key for a different ticket", async () => {
    const { env, ticket, client } = await setup(["ok"]);
    const other = await createTicket(env, "Other ticket", "A different problem entirely.");
    await triage(client, ticket.id, "key-reuse-00001");
    const res = await triage(client, other.id, "key-reuse-00001");
    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe("IDEMPOTENCY_KEY_REUSED");
  });

  it("repairs malformed JSON once and records both attempts", async () => {
    const { ticket, client } = await setup(["malformed_json", "ok"]);
    const res = await triage(client, ticket.id, "key-repair-0001");
    expect(res.status).toBe(201);
    expect(res.body.run.repaired).toBe(true);
    expect(res.body.run.attempts.map((a: { outcome: string }) => a.outcome)).toEqual(["invalid_json", "ok"]);
  });

  it("survives a timeout with a backed-off retry", async () => {
    const { ticket, client } = await setup(["timeout", "ok"]);
    const res = await triage(client, ticket.id, "key-timeout-001");
    expect(res.status).toBe(201);
    expect(res.body.run.attempts.map((a: { kind: string }) => a.kind)).toEqual(["initial", "transport_retry"]);
  });

  it.each<[FakeMode[], string]>([
    [["schema_mismatch"], "invalid_output"],
    [["wrong_tool"], "tool_call_error"],
    [["timeout"], "timeout"],
    [["error_401"], "provider_error"],
  ])("fails loudly (502) and keeps the trace for %j", async (script, failureKind) => {
    const { env, ticket, client } = await setup(script);
    const res = await triage(client, ticket.id, "key-fail-000001");
    expect(res.status).toBe(502);
    expect(res.body.error.code).toBe("TRIAGE_FAILED");
    expect(res.body.error.details.run).toMatchObject({ status: "failed", failureKind, result: null });

    // The ticket itself was not touched by a failed run.
    const t = await client.get(`/api/tickets/${ticket.id}`);
    expect(t.body).toMatchObject({ priority: null, category: null });

    // Replaying the same key returns the same failure without calling the model again.
    const calls = env.provider.calls.length;
    const again = await triage(client, ticket.id, "key-fail-000001");
    expect(again.status).toBe(502);
    expect(again.body.error.details.replayed).toBe(true);
    expect(env.provider.calls).toHaveLength(calls);
  });

  it("lists the run history for a ticket, newest first", async () => {
    const { ticket, client } = await setup(["malformed_json", "malformed_json", "ok"]);
    await triage(client, ticket.id, "key-history-001"); // fails after repair
    await triage(client, ticket.id, "key-history-002"); // succeeds
    const res = await client.get(`/api/tickets/${ticket.id}/triage-runs`);
    expect(res.status).toBe(200);
    expect(res.body.items.map((r: { status: string }) => r.status)).toEqual(["succeeded", "failed"]);
    expect((await client.get(`/api/tickets/99999/triage-runs`)).status).toBe(404);
  });

  it("404s for a missing ticket without creating a run", async () => {
    const { env, client } = await setup(["ok"]);
    const res = await triage(client, 99999, "key-missing-001");
    expect(res.status).toBe(404);
    expect(await runCount(env)).toBe(0);
  });
});
