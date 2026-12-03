import type { ColumnType, Generated } from "kysely";
import type { Category, Priority, TicketStatus, TriageAttempt, TriageSuggestion, FailureKind } from "@ft/shared";

/** jsonb column: written as a JSON string, read back as a parsed value. */
type Json<T> = ColumnType<T, string, string>;
type CreatedAt = ColumnType<Date, never, never>;

export interface UsersTable {
  id: Generated<number>;
  email: string;
  name: string;
  password_hash: string;
  created_at: CreatedAt;
}

export interface TicketsTable {
  id: Generated<number>;
  title: string;
  description: string;
  status: Generated<TicketStatus>;
  priority: Priority | null;
  category: Category | null;
  created_by: number;
  created_at: CreatedAt;
  updated_at: ColumnType<Date, never, Date>;
}

export interface CommentsTable {
  id: Generated<number>;
  ticket_id: number;
  author_id: number;
  body: string;
  created_at: CreatedAt;
}

export interface TriageRunsTable {
  id: Generated<number>;
  ticket_id: number;
  idempotency_key: string;
  status: "running" | "succeeded" | "failed";
  prompt_version: string;
  provider: string;
  model: string;
  input: Json<unknown>;
  attempts: Json<TriageAttempt[]>;
  repaired: boolean;
  raw_output: string | null;
  result: Json<TriageSuggestion | null> | null;
  failure_kind: FailureKind | null;
  error_message: string | null;
  latency_ms: number | null;
  created_by: number;
  created_at: CreatedAt;
  completed_at: Date | null;
}

export interface Database {
  users: UsersTable;
  tickets: TicketsTable;
  comments: CommentsTable;
  triage_runs: TriageRunsTable;
}
