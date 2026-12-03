import { useRef } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { TicketDetail, TriageRun } from "@ft/shared";
import { api, ApiError } from "../api/client";
import { ErrorMessage, PriorityLabel } from "./ui";

function newKey(): string {
  return crypto.randomUUID();
}

/**
 * "Suggest triage" for one ticket. Each click gets a fresh Idempotency-Key; a
 * network-level retry of that click reuses the key, so the server runs the
 * model (and writes the run) at most once for it.
 */
export function TriagePanel({ ticket }: { ticket: TicketDetail }) {
  const qc = useQueryClient();
  const keyRef = useRef<string>("");

  const runs = useQuery({ queryKey: ["triage-runs", ticket.id], queryFn: () => api.listTriageRuns(ticket.id) });

  const suggest = useMutation({
    mutationFn: (key: string) => api.suggestTriage(ticket.id, key),
    retry: (count, err) => count < 1 && err instanceof ApiError && err.code === "NETWORK_ERROR",
    onSettled: () => qc.invalidateQueries({ queryKey: ["triage-runs", ticket.id] }),
  });

  const apply = useMutation({
    mutationFn: (run: TriageRun) => api.updateTicket(ticket.id, { priority: run.result!.priority, category: run.result!.category }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["ticket", ticket.id] }),
  });

  const suggestion = suggest.data?.run;
  const failedRun = suggest.error instanceof ApiError ? (suggest.error.details as { run?: TriageRun } | undefined)?.run : undefined;

  return (
    <section aria-labelledby="triage-heading" className="card">
      <h2 id="triage-heading">AI triage</h2>
      <p className="muted">Suggests a category, priority and one-line summary. Nothing changes until you apply it.</p>
      <button
        type="button"
        onClick={() => {
          keyRef.current = newKey();
          suggest.mutate(keyRef.current);
        }}
        disabled={suggest.isPending}
      >
        {suggest.isPending ? "Asking the model…" : "Suggest triage"}
      </button>
      <div aria-live="polite">
        {suggest.isPending && (
          <p role="status" className="muted">
            Waiting for a valid suggestion…
          </p>
        )}
        {suggest.isError && (
          <div role="alert" className="alert">
            <strong>Triage failed.</strong> {(suggest.error as Error).message}
            {failedRun && (
              <span>
                {" "}
                (run #{failedRun.id}, {failedRun.attempts.length} attempt(s); see history below)
              </span>
            )}
          </div>
        )}
        {suggestion?.result && (
          <div className="suggestion" data-testid="triage-suggestion">
            <dl>
              <dt>Category</dt>
              <dd>{suggestion.result.category}</dd>
              <dt>Priority</dt>
              <dd>
                <PriorityLabel priority={suggestion.result.priority} />
              </dd>
              <dt>Summary</dt>
              <dd>{suggestion.result.summary}</dd>
            </dl>
            <p className="muted small">
              {suggestion.model} · prompt {suggestion.promptVersion} · {suggestion.attempts.length} attempt(s)
              {suggestion.repaired ? " · repaired" : ""} · {suggestion.latencyMs} ms
            </p>
            <button type="button" onClick={() => apply.mutate(suggestion)} disabled={apply.isPending}>
              {apply.isPending ? "Applying…" : "Apply suggestion"}
            </button>
            {apply.isError && <ErrorMessage error={apply.error} title="Could not apply" />}
            {apply.isSuccess && <p role="status">Applied.</p>}
          </div>
        )}
      </div>

      <details>
        <summary>Run history ({runs.data?.items.length ?? 0})</summary>
        {runs.isError && <ErrorMessage error={runs.error} />}
        <table className="runs">
          <caption className="sr-only">Triage runs for this ticket</caption>
          <thead>
            <tr>
              <th scope="col">Run</th>
              <th scope="col">Status</th>
              <th scope="col">Attempts</th>
              <th scope="col">Latency</th>
            </tr>
          </thead>
          <tbody>
            {runs.data?.items.map((r) => (
              <tr key={r.id}>
                <td>#{r.id}</td>
                <td>
                  {r.status}
                  {r.failureKind ? ` (${r.failureKind})` : ""}
                </td>
                <td>{r.attempts.map((a) => a.outcome).join(" → ")}</td>
                <td>{r.latencyMs ?? "–"} ms</td>
              </tr>
            ))}
          </tbody>
        </table>
      </details>
    </section>
  );
}
