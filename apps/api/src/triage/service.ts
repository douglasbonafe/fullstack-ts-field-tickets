import type { Kysely, Selectable } from "kysely";
import type { TriageResponse, TriageRun } from "@ft/shared";
import type { Database, TriageRunsTable } from "../db/schema.js";
import { AppError, notFound } from "../http/errors.js";
import type { Logger } from "../logger.js";
import type { LlmProvider } from "./provider.js";
import { PROMPT_VERSION } from "./prompt.js";
import { TriageFailedError, runTriage, type ReliabilityOptions, type TriageTrace } from "./reliability.js";

type RunRow = Selectable<TriageRunsTable>;

export function toTriageRun(row: RunRow): TriageRun {
  return {
    id: row.id,
    ticketId: row.ticket_id,
    status: row.status,
    promptVersion: row.prompt_version,
    provider: row.provider,
    model: row.model,
    attempts: row.attempts,
    repaired: row.repaired,
    failureKind: row.failure_kind,
    latencyMs: row.latency_ms,
    result: row.result,
    createdAt: row.created_at.toISOString(),
  };
}

export interface TriageServiceDeps {
  db: Kysely<Database>;
  provider: LlmProvider;
  logger: Logger;
  reliability: Partial<ReliabilityOptions>;
}

/**
 * Runs "suggest triage" at most once per Idempotency-Key.
 *
 * The UNIQUE constraint on triage_runs.idempotency_key is the lock: the first
 * request inserts a `running` row and calls the model; a concurrent or later
 * request with the same key finds that row instead of inserting a second one.
 * Completed runs (success or failure) are replayed as-is. A new attempt needs
 * a new key.
 */
export function createTriageService({ db, provider, logger, reliability }: TriageServiceDeps) {
  function replay(row: RunRow, ticketId: number): TriageResponse {
    if (row.ticket_id !== ticketId) {
      throw new AppError(422, "IDEMPOTENCY_KEY_REUSED", "This Idempotency-Key was already used for a different ticket");
    }
    if (row.status === "running") {
      throw new AppError(409, "TRIAGE_IN_PROGRESS", "A triage run with this Idempotency-Key is still in progress", {
        runId: row.id,
      });
    }
    if (row.status === "failed") throw failedError(toTriageRun(row), true);
    return { replayed: true, run: toTriageRun(row) };
  }

  async function suggest(ticketId: number, idempotencyKey: string, userId: number): Promise<TriageResponse> {
    const ticket = await db
      .selectFrom("tickets")
      .select(["id", "title", "description"])
      .where("id", "=", ticketId)
      .executeTakeFirst();
    if (!ticket) throw notFound("Ticket");

    const existing = await db.selectFrom("triage_runs").selectAll().where("idempotency_key", "=", idempotencyKey).executeTakeFirst();
    if (existing) return replay(existing, ticketId);

    const input = { ticketId: ticket.id, title: ticket.title, description: ticket.description };
    const inserted = await db
      .insertInto("triage_runs")
      .values({
        ticket_id: ticket.id,
        idempotency_key: idempotencyKey,
        status: "running",
        prompt_version: PROMPT_VERSION,
        provider: provider.name,
        model: provider.model,
        input: JSON.stringify(input),
        attempts: "[]",
        repaired: false,
        created_by: userId,
      })
      .onConflict((oc) => oc.column("idempotency_key").doNothing())
      .returning("id")
      .executeTakeFirst();

    if (!inserted) {
      // Lost the race to a concurrent request with the same key.
      const winner = await db.selectFrom("triage_runs").selectAll().where("idempotency_key", "=", idempotencyKey).executeTakeFirstOrThrow();
      return replay(winner, ticketId);
    }

    let trace: TriageTrace;
    try {
      trace = await runTriage(provider, input, reliability);
    } catch (err) {
      if (!(err instanceof TriageFailedError)) {
        await db
          .updateTable("triage_runs")
          .set({ status: "failed", failure_kind: "provider_error", error_message: String(err), completed_at: new Date() })
          .where("id", "=", inserted.id)
          .execute();
        throw err;
      }
      trace = err.trace;
    }

    const row = await db
      .updateTable("triage_runs")
      .set({
        status: trace.outcome,
        attempts: JSON.stringify(trace.attempts),
        repaired: trace.repaired,
        raw_output: trace.rawOutput,
        result: trace.result ? JSON.stringify(trace.result) : null,
        failure_kind: trace.failureKind,
        error_message: trace.errorMessage,
        latency_ms: trace.totalLatencyMs,
        completed_at: new Date(),
      })
      .where("id", "=", inserted.id)
      .returningAll()
      .executeTakeFirstOrThrow();

    // One structured log line per run: the trace, minus the ticket text.
    logger.info("triage_run", {
      runId: row.id,
      ticketId,
      promptVersion: trace.promptVersion,
      provider: trace.provider,
      model: trace.model,
      outcome: trace.outcome,
      failureKind: trace.failureKind,
      repaired: trace.repaired,
      attempts: trace.attempts.map((a) => ({ n: a.n, kind: a.kind, outcome: a.outcome, latencyMs: a.latencyMs })),
      latencyMs: trace.totalLatencyMs,
    });

    const run = toTriageRun(row);
    if (trace.outcome === "failed") throw failedError(run, false);
    return { replayed: false, run };
  }

  async function listRuns(ticketId: number): Promise<TriageRun[]> {
    const rows = await db
      .selectFrom("triage_runs")
      .selectAll()
      .where("ticket_id", "=", ticketId)
      .orderBy("created_at", "desc")
      .orderBy("id", "desc")
      .execute();
    return rows.map(toTriageRun);
  }

  return { suggest, listRuns };
}

function failedError(run: TriageRun, replayed: boolean): AppError {
  return new AppError(502, "TRIAGE_FAILED", `Triage failed: ${run.failureKind ?? "unknown"} after ${run.attempts.length} attempt(s)`, {
    replayed,
    run,
  });
}
