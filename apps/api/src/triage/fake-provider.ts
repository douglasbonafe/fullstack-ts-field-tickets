import type { Category, Priority, TriageSuggestion } from "@ft/shared";
import type { FakeMode } from "../config.js";
import { ProviderError, type LlmProvider, type LlmRequest, type LlmResponse } from "./provider.js";
import { TRIAGE_TOOL_NAME } from "./prompt.js";

/**
 * Offline, deterministic stand-in for a real model.
 *
 * `script` lists what each successive call does; once exhausted, the last mode
 * repeats. This is how tests (and you, via FAKE_LLM_SCRIPT) drive the
 * reliability layer through every failure mode without network or keys.
 */
export class FakeProvider implements LlmProvider {
  readonly name = "fake";
  readonly model = "fake-triage-1";
  readonly calls: LlmRequest[] = [];
  private readonly script: FakeMode[];
  private readonly latencyMs: number;

  constructor(opts: { script?: FakeMode[]; latencyMs?: number } = {}) {
    this.script = opts.script?.length ? [...opts.script] : ["ok"];
    this.latencyMs = opts.latencyMs ?? 0;
  }

  async complete(req: LlmRequest, { signal }: { signal: AbortSignal }): Promise<LlmResponse> {
    const mode = this.script[Math.min(this.calls.length, this.script.length - 1)] ?? "ok";
    this.calls.push(structuredClone(req));

    if (mode === "timeout") {
      // Hang until the caller gives up.
      await new Promise<never>((_, reject) => {
        signal.addEventListener("abort", () => reject(signal.reason), { once: true });
      });
    }
    await sleep(this.latencyMs, signal);

    const ticketText = req.messages[0]?.content ?? "";
    switch (mode) {
      case "ok":
        return toolCall(JSON.stringify(deterministicTriage(ticketText)));
      case "malformed_json":
        return toolCall('{"category": "bug", "priority": "high", "summary": "Customers cannot');
      case "schema_mismatch":
        return toolCall(JSON.stringify({ category: "hardware", priority: "P1", summary: "Broken", confidence: 0.9 }));
      case "no_tool_call":
        return { toolCall: null, text: "This looks like a bug, probably high priority." };
      case "wrong_tool":
        return { toolCall: { name: "search_knowledge_base", arguments: '{"query":"login"}' }, text: "" };
      case "error_503":
        throw new ProviderError("fake upstream returned 503 Service Unavailable", true, 503);
      case "error_401":
        throw new ProviderError("fake upstream returned 401 Unauthorized", false, 401);
      default:
        throw new Error(`unhandled fake mode: ${String(mode)}`);
    }
  }
}

function toolCall(args: string): LlmResponse {
  return { toolCall: { name: TRIAGE_TOOL_NAME, arguments: args }, text: "" };
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const t = setTimeout(resolve, ms);
    signal.addEventListener(
      "abort",
      () => {
        clearTimeout(t);
        reject(signal.reason);
      },
      { once: true },
    );
  });
}

const RULES: { pattern: RegExp; category: Category; priority: Priority }[] = [
  { pattern: /\b(outage|down|data loss|breach|security|500 error|crash(es|ed)?)\b/i, category: "bug", priority: "urgent" },
  { pattern: /\b(invoice|billing|charged?|refund|payment)\b/i, category: "billing", priority: "high" },
  { pattern: /\b(password|login|log in|sign in|2fa|locked out)\b/i, category: "account", priority: "high" },
  { pattern: /\b(error|bug|broken|fails?|not working)\b/i, category: "bug", priority: "medium" },
  { pattern: /\b(feature|would be nice|please add|request)\b/i, category: "feature_request", priority: "low" },
];

/** Keyword rules over the ticket text. Deterministic so tests and E2E can assert exact values. */
export function deterministicTriage(ticketPrompt: string): TriageSuggestion {
  const title = /<title>([\s\S]*?)<\/title>/.exec(ticketPrompt)?.[1]?.trim() ?? "Ticket";
  const description = /<description>([\s\S]*?)<\/description>/.exec(ticketPrompt)?.[1]?.trim() ?? "";
  const text = `${title}\n${description}`;
  const rule = RULES.find((r) => r.pattern.test(text));
  const firstSentence = description.split(/(?<=[.!?])\s/)[0] ?? description;
  const summary = `${title}: ${firstSentence}`.slice(0, 280);
  return {
    category: rule?.category ?? "question",
    priority: rule?.priority ?? "low",
    summary: summary.length >= 10 ? summary : `${summary} (no detail)`,
  };
}
