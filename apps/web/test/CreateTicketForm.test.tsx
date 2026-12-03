import { describe, expect, it, vi } from "vitest";
import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { CreateTicketForm } from "../src/components/CreateTicketForm";
import { json, mockFetch, renderWithClient } from "./utils";

describe("CreateTicketForm", () => {
  it("shows field errors from the shared schema and does not call the API", async () => {
    const calls = mockFetch(() => json(500, {}));
    renderWithClient(<CreateTicketForm onCreated={() => {}} />);
    await userEvent.type(screen.getByLabelText("Title"), "abc");
    await userEvent.click(screen.getByRole("button", { name: "Create ticket" }));

    const title = screen.getByLabelText("Title");
    expect(title).toHaveAttribute("aria-invalid", "true");
    expect(title).toHaveAccessibleDescription("Title must be at least 5 characters");
    expect(screen.getByLabelText("Description")).toHaveAccessibleDescription("Description must be at least 10 characters");
    expect(calls).toHaveLength(0);
  });

  it("posts trimmed input and reports the created ticket", async () => {
    const created = { id: 7, title: "Export fails", description: "CSV export returns an error.", status: "open" };
    const calls = mockFetch(() => json(201, created));
    const onCreated = vi.fn();
    renderWithClient(<CreateTicketForm onCreated={onCreated} />);
    await userEvent.type(screen.getByLabelText("Title"), "  Export fails ");
    await userEvent.type(screen.getByLabelText("Description"), "CSV export returns an error.");
    await userEvent.click(screen.getByRole("button", { name: "Create ticket" }));

    await vi.waitFor(() => expect(onCreated).toHaveBeenCalledWith(created));
    expect(calls[0]!.url).toBe("/api/tickets");
    expect(JSON.parse(String(calls[0]!.init.body))).toEqual({ title: "Export fails", description: "CSV export returns an error." });
  });

  it("maps server-side validation errors onto the fields", async () => {
    mockFetch(() =>
      json(400, {
        error: { code: "VALIDATION_ERROR", message: "Request validation failed", details: [{ path: "title", message: "Title already used" }] },
      }),
    );
    renderWithClient(<CreateTicketForm onCreated={() => {}} />);
    await userEvent.type(screen.getByLabelText("Title"), "Export fails");
    await userEvent.type(screen.getByLabelText("Description"), "CSV export returns an error.");
    await userEvent.click(screen.getByRole("button", { name: "Create ticket" }));
    expect(await screen.findByText("Title already used")).toBeInTheDocument();
  });

  it("shows a non-validation server error as an alert", async () => {
    mockFetch(() => json(500, { error: { code: "INTERNAL", message: "Internal server error" } }));
    renderWithClient(<CreateTicketForm onCreated={() => {}} />);
    await userEvent.type(screen.getByLabelText("Title"), "Export fails");
    await userEvent.type(screen.getByLabelText("Description"), "CSV export returns an error.");
    await userEvent.click(screen.getByRole("button", { name: "Create ticket" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Internal server error");
  });
});
