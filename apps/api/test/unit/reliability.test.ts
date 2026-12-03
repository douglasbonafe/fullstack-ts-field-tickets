import { describe, expect, it } from "vitest";
import { FakeProvider } from "../../src/triage/fake-provider.js";
import { backoffDelay, runTriage, TriageFailedError, validateResponse, type ReliabilityOptions } from "../../src/triage/reliability.js";
import { PROMPT_VERSION, TRIAGE_TOOL_NAME } from "../../src/triage/prompt.js";
import { ProviderError, type LlmProvider } from "../../src/triage/provider.js";
import type { FakeMode } from "../../src/config.js";

const input = {
  ticketId: 42,
  title: "Checkout outage",
  description: "Customers get a 500 error at checkout since 09:10. Orders are failing.",
};

/** Deterministic options: no real sleeping, jitter pinned to its maximum. */
function harness(overrides: Partial<ReliabilityOptions> = {}) {
  const sleeps: number[] = [];
  const opts: Partial<ReliabilityOptions> = {
    timeoutMs: 50,
    maxTransportRetries: 2,
    maxRepairs: 1,
    backoffBaseMs: 100,
    backoffMaxMs: 1000,
    sleep: async (ms) => {
      sleeps.push(ms);
    },
    random: () => 1,
    ...overrides,
  };
  return { opts, sleeps };
}

async function expectFailure(p: Promise<unknown>): Promise<TriageFailedError> {
  const err = await p.then(
    () => {
      throw new Error("expected runTriage to fail");
    },
    (e: unknown) => e,
  );
  expect(err).toBeInstanceOf(TriageFailedError);
  return err as TriageFailedError;
}

const fake = (...script: FakeMode[]) => new FakeProvider({ script });

describe("runTriage: happy path", () => {
  it("returns a schema-valid suggestion and a complete trace", async () => {
    const { opts } = harness();
    const trace = await runTriage(fake("ok"), input, opts);
    expect(trace.outcome).toBe("succeeded");
    expect(trace.result).toEqual({
      category: "bug",
      priority: "urgent",
      summary: "Checkout outage: Customers get a 500 error at checkout since 09:10.",
    });
    expect(trace).toMatchObject({ promptVersion: PROMPT_VERSION, provider: "fake", model: "fake-triage-1", repaired: false, failureKind: null });
    expect(trace.input).toEqual(input);
    expect(trace.attempts).toHaveLength(1);
    expect(trace.attempts[0]).toMatchObject({ n: 1, kind: "initial", outcome: "ok" });
    expect(trace.rawOutput).toContain('"category":"bug"');
  });

  it("wraps the ticket as untrusted data and offers exactly one tool", async () => {
    const provider = fake("ok");
    await runTriage(provider, input, harness().opts);
    const req = provider.calls[0]!;
    expect(req.messages[0]!.content).toContain('<ticket id="42">');
    expect(req.system).toMatch(/untrusted/i);
    expect(req.tool.name).toBe(TRIAGE_TOOL_NAME);
    expect(req.tool.inputSchema).toMatchObject({ type: "object", additionalProperties: false, required: ["category", "priority", "summary"] });
  });
});

describe("runTriage: timeouts and transport errors", () => {
  it("times out a hanging call, backs off, and succeeds on retry", async () => {
    const { opts, sleeps } = harness();
    const provider = fake("timeout", "ok");
    const trace = await runTriage(provider, input, opts);
    expect(trace.outcome).toBe("succeeded");
    expect(trace.attempts.map((a) => [a.kind, a.outcome])).toEqual([
      ["initial", "timeout"],
      ["transport_retry", "ok"],
    ]);
    expect(trace.attempts[0]!.latencyMs).toBeGreaterThanOrEqual(45);
    expect(sleeps).toEqual([100]);
    // A transport retry resends the identical prompt.
    expect(provider.calls[1]!.messages).toEqual(provider.calls[0]!.messages);
  });

  it("uses exponential backoff and fails loudly when every retry times out", async () => {
    const { opts, sleeps } = harness();
    const err = await expectFailure(runTriage(fake("timeout"), input, opts));
    expect(err.trace.failureKind).toBe("timeout");
    expect(err.trace.attempts.map((a) => a.outcome)).toEqual(["timeout", "timeout", "timeout"]);
    expect(sleeps).toEqual([100, 200]);
    expect(err.message).toMatch(/timeout.*3 attempt/);
  });

  it("retries a retryable provider error (503)", async () => {
    const { opts } = harness();
    const trace = await runTriage(fake("error_503", "error_503", "ok"), input, opts);
    expect(trace.outcome).toBe("succeeded");
    expect(trace.attempts.map((a) => a.outcome)).toEqual(["provider_error", "provider_error", "ok"]);
  });

  it("does not retry a non-retryable provider error (401)", async () => {
    const { opts, sleeps } = harness();
    const provider = fake("error_401", "ok");
    const err = await expectFailure(runTriage(provider, input, opts));
    expect(err.trace.failureKind).toBe("provider_error");
    expect(provider.calls).toHaveLength(1);
    expect(sleeps).toEqual([]);
  });

  it("does not retry an unknown exception from an adapter", async () => {
    let calls = 0;
    const buggy: LlmProvider = {
      name: "buggy",
      model: "m",
      complete: async () => {
        calls++;
        throw new TypeError("cannot read properties of undefined");
      },
    };
    const err = await expectFailure(runTriage(buggy, input, harness().opts));
    expect(calls).toBe(1);
    expect(err.trace.attempts[0]!.error).toContain("cannot read properties");
  });

  it("still times out when a provider ignores the abort signal", async () => {
    const deaf: LlmProvider = { name: "deaf", model: "m", complete: () => new Promise(() => {}) };
    const err = await expectFailure(runTriage(deaf, input, harness({ maxTransportRetries: 0 }).opts));
    expect(err.trace.failureKind).toBe("timeout");
  });
});

describe("runTriage: broken structured output", () => {
  it.each<[FakeMode, string]>([
    ["malformed_json", "invalid_json"],
    ["schema_mismatch", "schema_mismatch"],
    ["no_tool_call", "tool_call_error"],
    ["wrong_tool", "tool_call_error"],
  ])("repairs %s once and succeeds", async (mode, outcome) => {
    const { opts, sleeps } = harness();
    const provider = fake(mode, "ok");
    const trace = await runTriage(provider, input, opts);
    expect(trace.outcome).toBe("succeeded");
    expect(trace.repaired).toBe(true);
    expect(trace.attempts.map((a) => [a.kind, a.outcome])).toEqual([
      ["initial", outcome],
      ["repair", "ok"],
    ]);
    expect(sleeps).toEqual([]); // repairs are not backed off
    // The repair turn shows the model its own output and the validator's complaint.
    const repairMessages = provider.calls[1]!.messages;
    expect(repairMessages).toHaveLength(3);
    expect(repairMessages[1]!.role).toBe("assistant");
    expect(repairMessages[2]!.content).toContain("rejected by the validator");
    expect(repairMessages[2]!.content).toContain(trace.attempts[0]!.error!);
  });

  it("fails loudly with invalid_output after one failed repair", async () => {
    const provider = fake("malformed_json", "schema_mismatch");
    const err = await expectFailure(runTriage(provider, input, harness().opts));
    expect(provider.calls).toHaveLength(2);
    expect(err.trace.failureKind).toBe("invalid_output");
    expect(err.trace.result).toBeNull();
    expect(err.trace.repaired).toBe(false);
    expect(err.trace.errorMessage).toMatch(/category|priority|summary/);
    expect(err.trace.rawOutput).toContain("hardware");
  });

  it("fails loudly with tool_call_error when the model never calls the tool", async () => {
    const err = await expectFailure(runTriage(fake("no_tool_call"), input, harness().opts));
    expect(err.trace.failureKind).toBe("tool_call_error");
    expect(err.trace.attempts).toHaveLength(2);
    expect(err.trace.rawOutput).toContain("probably high priority");
  });

  it("keeps the transport and repair budgets separate", async () => {
    const { opts, sleeps } = harness();
    const trace = await runTriage(fake("timeout", "malformed_json", "error_503", "ok"), input, opts);
    expect(trace.outcome).toBe("succeeded");
    expect(trace.attempts.map((a) => a.kind)).toEqual(["initial", "transport_retry", "repair", "transport_retry"]);
    expect(sleeps).toEqual([100, 200]);
  });
});

describe("validateResponse", () => {
  it("rejects extra keys (strict schema)", () => {
    const v = validateResponse({
      toolCall: { name: TRIAGE_TOOL_NAME, arguments: JSON.stringify({ category: "bug", priority: "low", summary: "A long enough summary", extra: 1 }) },
      text: "",
    });
    expect(v.ok).toBe(false);
    if (!v.ok) expect(v.outcome).toBe("schema_mismatch");
  });
});

describe("backoffDelay", () => {
  it("doubles per retry, caps, and jitters within [cap/2, cap]", () => {
    const o = { backoffBaseMs: 250, backoffMaxMs: 1500 };
    expect([0, 1, 2, 3].map((r) => backoffDelay(r, o, () => 1))).toEqual([250, 500, 1000, 1500]);
    expect(backoffDelay(2, o, () => 0)).toBe(500);
  });
});

describe("ProviderError", () => {
  it("carries retryability and status", () => {
    const e = new ProviderError("x", true, 503);
    expect([e.retryable, e.status]).toEqual([true, 503]);
  });
});
