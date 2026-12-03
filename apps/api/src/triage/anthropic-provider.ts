import Anthropic from "@anthropic-ai/sdk";
import { ProviderError, type LlmProvider, type LlmRequest, type LlmResponse } from "./provider.js";

/**
 * Live provider (opt-in: LLM_PROVIDER=anthropic + ANTHROPIC_API_KEY).
 *
 * - The SDK's own retries are disabled (maxRetries: 0): the reliability layer
 *   owns timeouts, retries and backoff, so they are counted and traced in one place.
 * - The tool is `strict` and the prompt asks for exactly one call. Claude Sonnet 5.5
 *   rejects forced tool_choice, so tool_choice stays "auto" and the reliability
 *   layer handles the case where the model answers in text instead.
 * - Server-side refusal fallback is enabled ("default" routing).
 */
export class AnthropicProvider implements LlmProvider {
  readonly name = "anthropic";
  private readonly client: Anthropic;

  constructor(
    readonly model: string,
    opts: { apiKey?: string; fetch?: typeof fetch } = {},
  ) {
    this.client = new Anthropic({
      ...(opts.apiKey ? { apiKey: opts.apiKey } : {}),
      ...(opts.fetch ? { fetch: opts.fetch } : {}),
      maxRetries: 0,
    });
  }

  async complete(req: LlmRequest, { signal }: { signal: AbortSignal }): Promise<LlmResponse> {
    let message: Anthropic.Beta.BetaMessage;
    try {
      message = await this.client.beta.messages.create(
        {
          model: this.model,
          max_tokens: 4096,
          betas: ["server-side-fallback-2026-07-01"],
          fallbacks: "default",
          output_config: { effort: "low" },
          system: req.system,
          messages: req.messages,
          tools: [
            {
              name: req.tool.name,
              description: req.tool.description,
              strict: true,
              input_schema: req.tool.inputSchema as Anthropic.Beta.BetaTool.InputSchema,
            },
          ],
          tool_choice: { type: "auto" },
        },
        { signal },
      );
    } catch (err) {
      throw mapError(err);
    }

    if (message.stop_reason === "refusal") {
      throw new ProviderError(`model refused (${message.stop_details?.category ?? "unknown"})`, false);
    }

    let text = "";
    let toolCall: LlmResponse["toolCall"] = null;
    for (const block of message.content) {
      if (block.type === "text") text += block.text;
      if (block.type === "tool_use" && toolCall === null) {
        toolCall = { name: block.name, arguments: JSON.stringify(block.input) };
      }
    }
    return { toolCall, text };
  }
}

function mapError(err: unknown): unknown {
  if (err instanceof Anthropic.APIUserAbortError) return err; // our own timeout; let the caller classify it
  if (err instanceof Anthropic.APIConnectionError) return new ProviderError(err.message, true);
  if (err instanceof Anthropic.RateLimitError) return new ProviderError(err.message, true, 429);
  if (err instanceof Anthropic.InternalServerError) return new ProviderError(err.message, true, err.status);
  if (err instanceof Anthropic.APIError) {
    // 408/409 are transient; other 4xx (auth, bad request, not found) are not.
    const retryable = err.status === 408 || err.status === 409;
    return new ProviderError(err.message, retryable, err.status);
  }
  return err;
}
