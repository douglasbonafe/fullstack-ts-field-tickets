import type {
  ApiErrorBody,
  Comment,
  CreateTicketInput,
  ErrorCode,
  ListTicketsQuery,
  Page,
  Ticket,
  TicketDetail,
  TriageResponse,
  TriageRun,
  UpdateTicketInput,
  User,
} from "@ft/shared";

/** An error response from the API, already parsed into the shared shape. */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: ErrorCode | "NETWORK_ERROR",
    message: string,
    readonly details?: unknown,
  ) {
    super(message);
    this.name = "ApiError";
  }

  /** Field -> message map for VALIDATION_ERROR responses. */
  fieldErrors(): Record<string, string> {
    if (this.code !== "VALIDATION_ERROR" || !Array.isArray(this.details)) return {};
    return Object.fromEntries((this.details as { path: string; message: string }[]).map((d) => [d.path, d.message]));
  }
}

let authToken: string | null = null;
export function setAuthToken(token: string | null) {
  authToken = token;
}

async function request<T>(method: string, path: string, body?: unknown, headers: Record<string, string> = {}): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`/api${path}`, {
      method,
      headers: {
        ...(body !== undefined ? { "content-type": "application/json" } : {}),
        ...(authToken ? { authorization: `Bearer ${authToken}` } : {}),
        ...headers,
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
  } catch (e) {
    throw new ApiError(0, "NETWORK_ERROR", "Could not reach the server. Check your connection and try again.", e);
  }
  if (res.ok) return (await res.json()) as T;
  let parsed: ApiErrorBody | undefined;
  try {
    parsed = (await res.json()) as ApiErrorBody;
  } catch {
    /* non-JSON error body */
  }
  if (parsed?.error) throw new ApiError(res.status, parsed.error.code, parsed.error.message, parsed.error.details);
  throw new ApiError(res.status, "INTERNAL", `Unexpected response (${res.status})`);
}

export const api = {
  login: (email: string, password: string) => request<{ token: string; user: User }>("POST", "/auth/login", { email, password }),
  me: () => request<{ user: User }>("GET", "/auth/me"),
  listTickets: (q: Partial<ListTicketsQuery>) => {
    const params = new URLSearchParams();
    for (const [k, v] of Object.entries(q)) if (v !== undefined && v !== "") params.set(k, String(v));
    return request<Page<Ticket>>("GET", `/tickets?${params.toString()}`);
  },
  getTicket: (id: number) => request<TicketDetail>("GET", `/tickets/${id}`),
  createTicket: (input: CreateTicketInput) => request<Ticket>("POST", "/tickets", input),
  updateTicket: (id: number, patch: UpdateTicketInput) => request<Ticket>("PATCH", `/tickets/${id}`, patch),
  addComment: (id: number, body: string) => request<Comment>("POST", `/tickets/${id}/comments`, { body }),
  suggestTriage: (id: number, idempotencyKey: string) =>
    request<TriageResponse>("POST", `/tickets/${id}/triage`, undefined, { "Idempotency-Key": idempotencyKey }),
  listTriageRuns: (id: number) => request<{ items: TriageRun[] }>("GET", `/tickets/${id}/triage-runs`),
};
