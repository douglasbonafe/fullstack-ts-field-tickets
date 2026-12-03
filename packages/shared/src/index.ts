/**
 * Schemas and types shared by the API and the web app.
 * One definition of "a valid ticket" is used for client-side form validation,
 * server-side request validation, and LLM output validation.
 */
import { z } from "zod";

export const TICKET_STATUSES = ["open", "in_progress", "resolved", "closed"] as const;
export const PRIORITIES = ["low", "medium", "high", "urgent"] as const;
export const CATEGORIES = ["bug", "billing", "account", "feature_request", "question"] as const;

export const TicketStatus = z.enum(TICKET_STATUSES);
export const Priority = z.enum(PRIORITIES);
export const Category = z.enum(CATEGORIES);
export type TicketStatus = z.infer<typeof TicketStatus>;
export type Priority = z.infer<typeof Priority>;
export type Category = z.infer<typeof Category>;

export const STATUS_LABELS: Record<TicketStatus, string> = {
  open: "Open",
  in_progress: "In progress",
  resolved: "Resolved",
  closed: "Closed",
};

// ---------- Requests ----------

export const LoginInput = z.object({
  email: z.email("Enter a valid email address"),
  password: z.string().min(1, "Password is required"),
});
export type LoginInput = z.infer<typeof LoginInput>;

export const CreateTicketInput = z.object({
  title: z
    .string()
    .trim()
    .min(5, "Title must be at least 5 characters")
    .max(120, "Title must be at most 120 characters"),
  description: z
    .string()
    .trim()
    .min(10, "Description must be at least 10 characters")
    .max(5000, "Description must be at most 5000 characters"),
});
export type CreateTicketInput = z.infer<typeof CreateTicketInput>;

export const UpdateTicketInput = z
  .object({
    status: TicketStatus.optional(),
    priority: Priority.nullable().optional(),
    category: Category.nullable().optional(),
  })
  .strict()
  .refine((v) => Object.values(v).some((x) => x !== undefined), {
    message: "Provide at least one of status, priority, category",
  });
export type UpdateTicketInput = z.infer<typeof UpdateTicketInput>;

export const CreateCommentInput = z.object({
  body: z.string().trim().min(1, "Comment cannot be empty").max(2000),
});
export type CreateCommentInput = z.infer<typeof CreateCommentInput>;

export const ListTicketsQuery = z.object({
  status: TicketStatus.optional(),
  q: z.string().trim().max(100).optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(50).default(10),
});
export type ListTicketsQuery = z.infer<typeof ListTicketsQuery>;

/** Client-generated key that makes POST /triage safe to retry. */
export const IdempotencyKey = z
  .string()
  .regex(/^[A-Za-z0-9_-]{8,128}$/, "Idempotency-Key must be 8-128 chars of [A-Za-z0-9_-]");

// ---------- LLM structured output ----------

/** The only shape the triage feature accepts from a model. Anything else is rejected. */
export const TriageSuggestion = z
  .object({
    category: Category,
    priority: Priority,
    summary: z.string().trim().min(10).max(280),
  })
  .strict();
export type TriageSuggestion = z.infer<typeof TriageSuggestion>;

// ---------- Responses ----------

export interface User {
  id: number;
  email: string;
  name: string;
}

export interface Ticket {
  id: number;
  title: string;
  description: string;
  status: TicketStatus;
  priority: Priority | null;
  category: Category | null;
  createdBy: { id: number; name: string };
  createdAt: string;
  updatedAt: string;
}

export interface Comment {
  id: number;
  body: string;
  author: { id: number; name: string };
  createdAt: string;
}

export interface TicketDetail extends Ticket {
  comments: Comment[];
}

export interface Page<T> {
  items: T[];
  page: number;
  pageSize: number;
  total: number;
}

export type AttemptOutcome =
  | "ok"
  | "timeout"
  | "provider_error"
  | "invalid_json"
  | "schema_mismatch"
  | "tool_call_error";

export type FailureKind = "timeout" | "provider_error" | "invalid_output" | "tool_call_error";

export interface TriageAttempt {
  n: number;
  kind: "initial" | "transport_retry" | "repair";
  latencyMs: number;
  outcome: AttemptOutcome;
  rawOutput: string | null;
  error?: string;
}

export interface TriageRun {
  id: number;
  ticketId: number;
  status: "running" | "succeeded" | "failed";
  promptVersion: string;
  provider: string;
  model: string;
  attempts: TriageAttempt[];
  repaired: boolean;
  failureKind: FailureKind | null;
  latencyMs: number | null;
  result: TriageSuggestion | null;
  createdAt: string;
}

export interface TriageResponse {
  replayed: boolean;
  run: TriageRun;
}

export type ErrorCode =
  | "VALIDATION_ERROR"
  | "INVALID_JSON"
  | "UNAUTHORIZED"
  | "NOT_FOUND"
  | "IDEMPOTENCY_KEY_REUSED"
  | "TRIAGE_IN_PROGRESS"
  | "TRIAGE_FAILED"
  | "INTERNAL";

/** Every non-2xx response from the API has exactly this body. */
export interface ApiErrorBody {
  error: {
    code: ErrorCode;
    message: string;
    details?: unknown;
  };
}
