import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { Link, useNavigate, useSearchParams } from "react-router";
import { STATUS_LABELS, TICKET_STATUSES, TicketStatus } from "@ft/shared";
import { api } from "../api/client";
import { CreateTicketForm } from "../components/CreateTicketForm";
import { ErrorMessage, PriorityLabel, Spinner, StatusBadge } from "../components/ui";

const PAGE_SIZE = 10;

export function TicketsPage() {
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const statusParam = TicketStatus.safeParse(params.get("status"));
  const status = statusParam.success ? statusParam.data : undefined;
  const q = params.get("q") ?? "";
  const page = Math.max(1, Number(params.get("page")) || 1);

  const tickets = useQuery({
    queryKey: ["tickets", { status, q, page }],
    queryFn: () => api.listTickets({ status, q: q || undefined, page, pageSize: PAGE_SIZE }),
    placeholderData: keepPreviousData,
  });

  function update(next: Record<string, string | undefined>) {
    const p = new URLSearchParams(params);
    for (const [k, v] of Object.entries(next)) {
      if (v) p.set(k, v);
      else p.delete(k);
    }
    setParams(p);
  }

  const totalPages = tickets.data ? Math.max(1, Math.ceil(tickets.data.total / PAGE_SIZE)) : 1;

  return (
    <main className="layout">
      <section aria-labelledby="tickets-heading">
        <h1 id="tickets-heading">Tickets</h1>
        <form className="filters" role="search" onSubmit={(e) => e.preventDefault()}>
          <label>
            Status{" "}
            <select value={status ?? ""} onChange={(e) => update({ status: e.target.value || undefined, page: undefined })}>
              <option value="">All</option>
              {TICKET_STATUSES.map((s) => (
                <option key={s} value={s}>
                  {STATUS_LABELS[s]}
                </option>
              ))}
            </select>
          </label>
          <label>
            Search{" "}
            <input type="search" defaultValue={q} onChange={(e) => update({ q: e.target.value || undefined, page: undefined })} />
          </label>
        </form>

        {tickets.isPending && <Spinner label="Loading tickets…" />}
        {tickets.isError && <ErrorMessage error={tickets.error} title="Could not load tickets" />}
        {tickets.data && tickets.data.items.length === 0 && <p>No tickets match.</p>}
        {tickets.data && tickets.data.items.length > 0 && (
          <table className="tickets">
            <caption className="sr-only">Tickets, newest first</caption>
            <thead>
              <tr>
                <th scope="col">#</th>
                <th scope="col">Title</th>
                <th scope="col">Status</th>
                <th scope="col">Priority</th>
              </tr>
            </thead>
            <tbody>
              {tickets.data.items.map((t) => (
                <tr key={t.id}>
                  <td>{t.id}</td>
                  <td>
                    <Link to={`/tickets/${t.id}`}>{t.title}</Link>
                  </td>
                  <td>
                    <StatusBadge status={t.status} />
                  </td>
                  <td>
                    <PriorityLabel priority={t.priority} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        {tickets.data && (
          <nav aria-label="Pagination" className="pager">
            <button type="button" disabled={page <= 1} onClick={() => update({ page: String(page - 1) })}>
              Previous
            </button>
            <span>
              Page {page} of {totalPages} ({tickets.data.total} total)
            </span>
            <button type="button" disabled={page >= totalPages} onClick={() => update({ page: String(page + 1) })}>
              Next
            </button>
          </nav>
        )}
      </section>
      <aside>
        <CreateTicketForm onCreated={(t) => navigate(`/tickets/${t.id}`)} />
      </aside>
    </main>
  );
}
