import { describe, expect, it } from "vitest";
import { AnthropicProvider } from "../../src/triage/anthropic-provider.js";
import { ProviderError } from "../../src/triage/provider.js";
import { SYSTEM_PROMPT, TRIAGE_TOOL } from "../../src/triage/prompt.js";

/**
 * No network: the SDK is given a fetch stub. This checks the request we send
 * and how responses and HTTP errors are mapped. It does not prove the live API
 * accepts the request; that needs a real key (see README, "Honest limits").
 */
function stubFetch(status: number, body: unknown) {
  const requests: { url: string; body: Record<string, unknown>; headers: Headers }[] = [];
  const fn = async (url: string | URL | Request, init?: RequestInit) => {
    requests.push({ url: String(url), body: JSON.parse(String(init?.body)), headers: new Headers(init?.headers) });
    return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", "request-id": "req_test" } });
  };
  return { fetch: fn as unknown as typeof fetch, requests };
}

const message = (content: unknown[], stop_reason = "tool_use") => ({
  id: "msg_1",
  type: "message",
  role: "assistant",
  model: "claude-sonnet-5-5",
  content,
  stop_reason,
  stop_sequence: null,
  usage: { input_tokens: 10, output_tokens: 10 },
});

const req = { system: SYSTEM_PROMPT, messages: [{ role: "user" as const, content: "<ticket/>" }], tool: TRIAGE_TOOL };
const signal = new AbortController().signal;

describe("AnthropicProvider", () => {
  it("sends a strict tool, auto tool_choice, low effort and the fallback beta; maps tool_use", async () => {
    const stub = stubFetch(
      200,
      message([{ type: "tool_use", id: "tu_1", name: "record_triage", input: { category: "bug", priority: "high", summary: "Checkout fails for all users." } }]),
    );
    const p = new AnthropicProvider("claude-sonnet-5-5", { apiKey: "test-key", fetch: stub.fetch });
    const res = await p.complete(req, { signal });

    expect(res.toolCall?.name).toBe("record_triage");
    expect(JSON.parse(res.toolCall!.arguments)).toEqual({ category: "bug", priority: "high", summary: "Checkout fails for all users." });
    const sent = stub.requests[0]!;
    expect(sent.url).toContain("/v1/messages");
    expect(sent.body).toMatchObject({
      model: "claude-sonnet-5-5",
      system: SYSTEM_PROMPT,
      tool_choice: { type: "auto" },
      fallbacks: "default",
      output_config: { effort: "low" },
    });
    expect((sent.body.tools as { strict: boolean; name: string }[])[0]).toMatchObject({ name: "record_triage", strict: true });
    expect(sent.headers.get("anthropic-beta")).toContain("server-side-fallback-2026-07-01");
  });

  it("returns a null toolCall when the model answers in text", async () => {
    const stub = stubFetch(200, message([{ type: "text", text: "Looks like a bug." }], "end_turn"));
    const res = await new AnthropicProvider("claude-sonnet-5-5", { apiKey: "k", fetch: stub.fetch }).complete(req, { signal });
    expect(res).toEqual({ toolCall: null, text: "Looks like a bug." });
  });

  it.each([
    [529, true],
    [500, true],
    [429, true],
    [401, false],
    [400, false],
  ])("maps HTTP %i to ProviderError(retryable=%s)", async (status, retryable) => {
    const stub = stubFetch(status, { type: "error", error: { type: "api_error", message: "boom" } });
    const p = new AnthropicProvider("claude-sonnet-5-5", { apiKey: "k", fetch: stub.fetch });
    const err = await p.complete(req, { signal }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ProviderError);
    expect((err as ProviderError).retryable).toBe(retryable);
    expect(stub.requests).toHaveLength(1); // SDK retries are off; the reliability layer owns retries
  });

  it("treats a refusal as a non-retryable provider error", async () => {
    const stub = stubFetch(200, { ...message([], "refusal"), stop_details: { type: "refusal", category: "cyber", explanation: null } });
    const err = await new AnthropicProvider("claude-sonnet-5-5", { apiKey: "k", fetch: stub.fetch }).complete(req, { signal }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ProviderError);
    expect((err as ProviderError).retryable).toBe(false);
  });
});
