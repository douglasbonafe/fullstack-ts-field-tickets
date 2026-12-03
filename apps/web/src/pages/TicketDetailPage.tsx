import { useState, type FormEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useParams } from "react-router";
import { CATEGORIES, PRIORITIES, STATUS_LABELS, TICKET_STATUSES, type TicketStatus } from "@ft/shared";
import { api } from "../api/client";
import { TriagePanel } from "../components/TriagePanel";
import { ErrorMessage, Spinner, StatusBadge } from "../components/ui";

export function TicketDetailPage() {
  const id = Number(useParams().id);
  const qc = useQueryClient();
  const ticket = useQuery({ queryKey: ["ticket", id], queryFn: () => api.getTicket(id), enabled: Number.isInteger(id) });
  const [comment, setComment] = useState("");

  const updateStatus = useMutation({
    mutationFn: (status: TicketStatus) => api.updateTicket(id, { status }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["ticket", id] }),
  });
  const addComment = useMutation({
    mutationFn: (body: string) => api.addComment(id, body),
    onSuccess: async () => {
      setComment("");
      await qc.invalidateQueries({ queryKey: ["ticket", id] });
    },
  });

  if (ticket.isPending) return <main><Spinner label="Loading ticket…" /></main>;
  if (ticket.isError) return <main><ErrorMessage error={ticket.error} title="Could not load the ticket" /><Link to="/">Back to tickets</Link></main>;
  const t = ticket.data;

  function submitComment(e: FormEvent) {
    e.preventDefault();
    if (comment.trim()) addComment.mutate(comment.trim());
  }

  return (
    <main className="layout">
      <article aria-labelledby="ticket-title">
        <p>
          <Link to="/">← All tickets</Link>
        </p>
        <h1 id="ticket-title">
          #{t.id} {t.title}
        </h1>
        <p className="meta">
          <StatusBadge status={t.status} /> · priority <strong data-testid="ticket-priority">{t.priority ?? "untriaged"}</strong> · category{" "}
          <strong data-testid="ticket-category">{t.category ?? "untriaged"}</strong> · opened by {t.createdBy.name}
        </p>
        <p className="description">{t.description}</p>

        <div className="field inline">
          <label htmlFor="status-select">Status</label>
          <select
            id="status-select"
            value={t.status}
            disabled={updateStatus.isPending}
            onChange={(e) => updateStatus.mutate(e.target.value as TicketStatus)}
          >
            {TICKET_STATUSES.map((s) => (
              <option key={s} value={s}>
                {STATUS_LABELS[s]}
              </option>
            ))}
          </select>
          {updateStatus.isError && <ErrorMessage error={updateStatus.error} title="Could not update status" />}
        </div>

        <section aria-labelledby="comments-heading">
          <h2 id="comments-heading">Comments ({t.comments.length})</h2>
          <ul className="comments">
            {t.comments.map((c) => (
              <li key={c.id}>
                <strong>{c.author.name}</strong> <span className="muted small">{new Date(c.createdAt).toLocaleString()}</span>
                <p>{c.body}</p>
              </li>
            ))}
          </ul>
          <form onSubmit={submitComment} className="field">
            <label htmlFor="comment-body">Add a comment</label>
            <textarea id="comment-body" rows={2} value={comment} onChange={(e) => setComment(e.target.value)} />
            {addComment.isError && <ErrorMessage error={addComment.error} title="Could not add the comment" />}
            <button type="submit" disabled={addComment.isPending || !comment.trim()}>
              {addComment.isPending ? "Posting…" : "Post comment"}
            </button>
          </form>
        </section>
      </article>
      <aside>
        <TriagePanel ticket={t} />
        <p className="muted small">
          Allowed values: {CATEGORIES.join(", ")} / {PRIORITIES.join(", ")}
        </p>
      </aside>
    </main>
  );
}
