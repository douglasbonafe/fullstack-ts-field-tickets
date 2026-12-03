import type { Priority, TicketStatus } from "@ft/shared";
import { STATUS_LABELS } from "@ft/shared";
import { ApiError } from "../api/client";

export function StatusBadge({ status }: { status: TicketStatus }) {
  return (
    <span className={`badge badge-${status}`} data-testid="status-badge">
      {STATUS_LABELS[status]}
    </span>
  );
}

export function PriorityLabel({ priority }: { priority: Priority | null }) {
  return <span className={`priority priority-${priority ?? "none"}`}>{priority ?? "untriaged"}</span>;
}

export function Spinner({ label }: { label: string }) {
  return (
    <p role="status" aria-live="polite" className="muted">
      {label}
    </p>
  );
}

export function ErrorMessage({ error, title = "Something went wrong" }: { error: unknown; title?: string }) {
  const message = error instanceof ApiError ? error.message : error instanceof Error ? error.message : String(error);
  return (
    <div role="alert" className="alert">
      <strong>{title}.</strong> {message}
    </div>
  );
}

export function FieldError({ id, message }: { id: string; message?: string | undefined }) {
  if (!message) return null;
  return (
    <p id={id} className="field-error">
      {message}
    </p>
  );
}
