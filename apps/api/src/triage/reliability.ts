import { TriageSuggestion, type AttemptOutcome, type FailureKind, type TriageAttempt } from "@ft/shared";
import { ProviderError, type LlmMessage, type LlmProvider, type LlmResponse } from "./provider.js";
import {
  PROMPT_VERSION,
  SYSTEM_PROMPT,
  TRIAGE_TOOL,
  TRIAGE_TOOL_NAME,
  buildRepairPrompt,
  buildUserPrompt,
  type TriageInput,
} from "./prompt.js";

/**
 * The reliability layer around one "suggest triage" call.
 *
 * Two independent budgets:
 *  - transport retries: timeouts, 429/5xx, network errors. Retried with
 *    exponential backoff + jitter, same prompt.
 *  - repairs: the model answered but the output is unusable (not JSON, wrong
 *    shape, no tool call, wrong tool). Retried once immediately, with the
 *    validator's error fed back to the model.
 * Anything else (401, refusal, budget exhausted) fails loudly with the full trace.
 */

export interface ReliabilityOptions {
  timeoutMs: number;
  maxTransportRetries: number;
  maxRepairs: number;
  backoffBaseMs: number;
  backoffMaxMs: number;
  /** Injected for tests. */
  sleep?: (ms: number) => Promise<void>;
  random?: () => number;
  now?: () => number;
}

export const DEFAULT_RELIABILITY: ReliabilityOptions = {
  timeoutMs: 8000,
  maxTransportRetries: 2,
  maxRepairs: 1,
  backoffBaseMs: 250,
  backoffMaxMs: 4000,
};

export interface TriageTrace {
  promptVersion: string;
  provider: string;
  model: string;
  input: TriageInput;
  attempts: TriageAttempt[];
  outcome: "succeeded" | "failed";
  failureKind: FailureKind | null;
  repaired: boolean;
  totalLatencyMs: number;
  /** Raw output of the last attempt that produced any. */
  rawOutput: string | null;
  result: TriageSuggestion | null;
  errorMessage: string | null;
}

export class TriageFailedError extends Error {
  constructor(readonly trace: TriageTrace) {
    super(`triage failed (${trace.failureKind}) after ${trace.attempts.length} attempt(s): ${trace.errorMessage}`);
    this.name = "TriageFailedError";
  }
}

class TimeoutError extends Error {
  constructor(ms: number) {
    super(`provider call exceeded ${ms} ms`);
    this.name = "TimeoutError";
  }
}

/** Exponential backoff with "equal jitter": half fixed, half random. retry is 0-based. */
export function backoffDelay(retry: number, opts: Pick<ReliabilityOptions, "backoffBaseMs" | "backoffMaxMs">, random: () => number): number {
  const cap = Math.min(opts.backoffMaxMs, opts.backoffBaseMs * 2 ** retry);
  return Math.round(cap / 2 + (cap / 2) * random());
}

type Validation =
  | { ok: true; value: TriageSuggestion; raw: string }
  | { ok: false; outcome: Exclude<AttemptOutcome, "ok" | "timeout" | "provider_error">; problem: string; raw: string | null };

export function validateResponse(res: LlmResponse): Validation {
  if (!res.toolCall) {
    return { ok: false, outcome: "tool_call_error", problem: `No ${TRIAGE_TOOL_NAME} tool call was made.`, raw: res.text || null };
  }
  const raw = res.toolCall.arguments;
  if (res.toolCall.name !== TRIAGE_TOOL_NAME) {
    return { ok: false, outcome: "tool_call_error", problem: `Called unknown tool "${res.toolCall.name}"; only ${TRIAGE_TOOL_NAME} exists.`, raw };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (e) {
    return { ok: false, outcome: "invalid_json", problem: `Arguments are not valid JSON (${(e as Error).message}).`, raw };
  }
  const result = TriageSuggestion.safeParse(parsed);
  if (!result.success) {
    const problem = result.error.issues.map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`).join("; ");
    return { ok: false, outcome: "schema_mismatch", problem, raw };
  }
  return { ok: true, value: result.data, raw };
}

async function callWithTimeout(provider: LlmProvider, messages: LlmMessage[], timeoutMs: number): Promise<LlmResponse> {
  const controller = new AbortController();
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      const err = new TimeoutError(timeoutMs);
      controller.abort(err);
      reject(err);
    }, timeoutMs);
  });
  try {
    // Race, so a provider that ignores the abort signal still cannot hang the request.
    return await Promise.race([
      provider.complete({ system: SYSTEM_PROMPT, messages, tool: TRIAGE_TOOL }, { signal: controller.signal }),
      timeout,
    ]);
  } finally {
    clearTimeout(timer);
  }
}

function classifyThrown(err: unknown): { outcome: "timeout" | "provider_error"; retryable: boolean; message: string } {
  if (err instanceof TimeoutError) return { outcome: "timeout", retryable: true, message: err.message };
  if (err instanceof ProviderError) return { outcome: "provider_error", retryable: err.retryable, message: err.message };
  // Unknown errors (e.g. a bug in an adapter) are not retried: retrying a bug only hides it.
  return { outcome: "provider_error", retryable: false, message: err instanceof Error ? err.message : String(err) };
}

export async function runTriage(
  provider: LlmProvider,
  input: TriageInput,
  options: Partial<ReliabilityOptions> = {},
): Promise<TriageTrace> {
  const opts = { ...DEFAULT_RELIABILITY, ...options };
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const random = opts.random ?? Math.random;
  const now = opts.now ?? (() => performance.now());

  const baseMessages: LlmMessage[] = [{ role: "user", content: buildUserPrompt(input) }];
  let messages = baseMessages;
  const attempts: TriageAttempt[] = [];
  let transportRetries = 0;
  let repairs = 0;
  let nextKind: TriageAttempt["kind"] = "initial";
  let lastRaw: string | null = null;
  const startedAt = now();

  const finish = (
    outcome: TriageTrace["outcome"],
    extra: { result?: TriageSuggestion; failureKind?: FailureKind; errorMessage?: string },
  ): TriageTrace => ({
    promptVersion: PROMPT_VERSION,
    provider: provider.name,
    model: provider.model,
    input,
    attempts,
    outcome,
    failureKind: extra.failureKind ?? null,
    repaired: repairs > 0 && outcome === "succeeded",
    totalLatencyMs: Math.round(now() - startedAt),
    rawOutput: lastRaw,
    result: extra.result ?? null,
    errorMessage: extra.errorMessage ?? null,
  });

  for (;;) {
    const n = attempts.length + 1;
    const kind = nextKind;
    const t0 = now();
    let response: LlmResponse;
    try {
      response = await callWithTimeout(provider, messages, opts.timeoutMs);
    } catch (err) {
      const c = classifyThrown(err);
      attempts.push({ n, kind, latencyMs: Math.round(now() - t0), outcome: c.outcome, rawOutput: null, error: c.message });
      if (c.retryable && transportRetries < opts.maxTransportRetries) {
        await sleep(backoffDelay(transportRetries, opts, random));
        transportRetries++;
        nextKind = "transport_retry";
        continue; // same messages: a transport retry resends the same prompt
      }
      const trace = finish("failed", { failureKind: c.outcome, errorMessage: c.message });
      throw new TriageFailedError(trace);
    }

    const v = validateResponse(response);
    if (v.raw !== null) lastRaw = v.raw;
    if (v.ok) {
      attempts.push({ n, kind, latencyMs: Math.round(now() - t0), outcome: "ok", rawOutput: v.raw });
      return finish("succeeded", { result: v.value });
    }

    attempts.push({ n, kind, latencyMs: Math.round(now() - t0), outcome: v.outcome, rawOutput: v.raw, error: v.problem });
    if (repairs < opts.maxRepairs) {
      repairs++;
      nextKind = "repair";
      messages = [
        ...baseMessages,
        { role: "assistant", content: v.raw ?? "(no output)" },
        { role: "user", content: buildRepairPrompt(v.problem) },
      ];
      continue;
    }
    const failureKind: FailureKind = v.outcome === "tool_call_error" ? "tool_call_error" : "invalid_output";
    throw new TriageFailedError(finish("failed", { failureKind, errorMessage: v.problem }));
  }
}
