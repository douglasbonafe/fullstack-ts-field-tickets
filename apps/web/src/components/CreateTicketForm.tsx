import { useState, type FormEvent } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { CreateTicketInput, type Ticket } from "@ft/shared";
import { api, ApiError } from "../api/client";
import { ErrorMessage, FieldError } from "./ui";

type Errors = Partial<Record<"title" | "description", string>>;

/** Validates with the same zod schema the API uses, then shows server-side field errors too. */
export function CreateTicketForm({ onCreated }: { onCreated: (t: Ticket) => void }) {
  const qc = useQueryClient();
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [errors, setErrors] = useState<Errors>({});

  const mutation = useMutation({
    mutationFn: api.createTicket,
    onSuccess: async (ticket) => {
      setTitle("");
      setDescription("");
      await qc.invalidateQueries({ queryKey: ["tickets"] });
      onCreated(ticket);
    },
    onError: (err) => {
      if (err instanceof ApiError) setErrors(err.fieldErrors());
    },
  });

  function submit(e: FormEvent) {
    e.preventDefault();
    const parsed = CreateTicketInput.safeParse({ title, description });
    if (!parsed.success) {
      const next: Errors = {};
      for (const issue of parsed.error.issues) {
        const key = issue.path[0] as keyof Errors;
        next[key] ??= issue.message;
      }
      setErrors(next);
      return;
    }
    setErrors({});
    mutation.mutate(parsed.data);
  }

  const serverError = mutation.error instanceof ApiError && mutation.error.code !== "VALIDATION_ERROR" ? mutation.error : null;

  return (
    <form onSubmit={submit} noValidate aria-labelledby="new-ticket-heading" className="card">
      <h2 id="new-ticket-heading">New ticket</h2>
      <div className="field">
        <label htmlFor="ticket-title">Title</label>
        <input
          id="ticket-title"
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          aria-invalid={errors.title ? true : undefined}
          aria-describedby={errors.title ? "ticket-title-error" : undefined}
        />
        <FieldError id="ticket-title-error" message={errors.title} />
      </div>
      <div className="field">
        <label htmlFor="ticket-description">Description</label>
        <textarea
          id="ticket-description"
          rows={4}
          value={description}
          onChange={(e) => setDescription(e.target.value)}
          aria-invalid={errors.description ? true : undefined}
          aria-describedby={errors.description ? "ticket-description-error" : undefined}
        />
        <FieldError id="ticket-description-error" message={errors.description} />
      </div>
      {serverError && <ErrorMessage error={serverError} title="Could not create the ticket" />}
      <button type="submit" disabled={mutation.isPending}>
        {mutation.isPending ? "Creating…" : "Create ticket"}
      </button>
    </form>
  );
}
