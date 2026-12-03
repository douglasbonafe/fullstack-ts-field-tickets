/**
 * Provider-neutral contract for one LLM call that is expected to end in a
 * single tool call carrying the structured result.
 */
export interface LlmMessage {
  role: "user" | "assistant";
  content: string;
}

export interface LlmTool {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

export interface LlmRequest {
  system: string;
  messages: LlmMessage[];
  tool: LlmTool;
}

export interface LlmResponse {
  /** The tool call the model made, with its arguments as a raw JSON string. Null if it made none. */
  toolCall: { name: string; arguments: string } | null;
  /** Any plain text the model returned. */
  text: string;
}

export interface LlmProvider {
  readonly name: string;
  readonly model: string;
  complete(req: LlmRequest, opts: { signal: AbortSignal }): Promise<LlmResponse>;
}

/** A failure reported by the provider (HTTP error, refusal, network). */
export class ProviderError extends Error {
  constructor(
    message: string,
    readonly retryable: boolean,
    readonly status?: number,
  ) {
    super(message);
    this.name = "ProviderError";
  }
}
