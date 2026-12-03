import { describe, expect, it, vi } from "vitest";
import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { TicketDetail, TriageRun } from "@ft/shared";
import { TriagePanel } from "../src/components/TriagePanel";
import { json, mockFetch, renderWithClient } from "./utils";

const ticket: TicketDetail = {
  id: 3,
  title: "Checkout outage",
  description: "500 at checkout",
  status: "open",
  priority: null,
  category: null,
  createdBy: { id: 1, name: "Demo Agent" },
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
  comments: [],
};

const run = (over: Partial<TriageRun> = {}): TriageRun => ({
  id: 11,
  ticketId: 3,
  status: "succeeded",
  promptVersion: "triage-v1",
  provider: "fake",
  model: "fake-triage-1",
  attempts: [
    { n: 1, kind: "initial", latencyMs: 3, outcome: "invalid_json", rawOutput: "{", error: "bad json" },
    { n: 2, kind: "repair", latencyMs: 2, outcome: "ok", rawOutput: "{}" },
  ],
  repaired: true,
  failureKind: null,
  latencyMs: 5,
  result: { category: "bug", priority: "urgent", summary: "Checkout returns 500 for all users." },
  createdAt: "2026-01-01T00:00:00.000Z",
  ...over,
});

describe("TriagePanel", () => {
  it("sends an Idempotency-Key and renders the structured suggestion", async () => {
    const calls = mockFetch((url, init) =>
      init.method === "POST" ? json(201, { replayed: false, run: run() }) : json(200, { items: [] }),
    );
    renderWithClient(<TriagePanel ticket={ticket} />);
    await userEvent.click(screen.getByRole("button", { name: "Suggest triage" }));

    const card = await screen.findByTestId("triage-suggestion");
    expect(within(card).getByText("urgent")).toBeInTheDocument();
    expect(within(card).getByText("Checkout returns 500 for all users.")).toBeInTheDocument();
    expect(card).toHaveTextContent("2 attempt(s) · repaired");
    const post = calls.find((c) => c.init.method === "POST")!;
    expect(post.url).toBe("/api/tickets/3/triage");
    expect((post.init.headers as Record<string, string>)["Idempotency-Key"]).toMatch(/^[0-9a-f-]{36}$/);
  });

  it("reuses the same key when it retries after a network error", async () => {
    let posts = 0;
    const calls = mockFetch((_url, init) => {
      if (init.method !== "POST") return json(200, { items: [] });
      posts++;
      if (posts === 1) throw new TypeError("Failed to fetch");
      return json(200, { replayed: true, run: run() });
    });
    renderWithClient(<TriagePanel ticket={ticket} />);
    await userEvent.click(screen.getByRole("button", { name: "Suggest triage" }));
    await screen.findByTestId("triage-suggestion", {}, { timeout: 3000 });

    const keys = calls.filter((c) => c.init.method === "POST").map((c) => (c.init.headers as Record<string, string>)["Idempotency-Key"]);
    expect(keys).toHaveLength(2);
    expect(keys[0]).toBe(keys[1]);
  });

  it("uses a new key for a new click", async () => {
    const calls = mockFetch((_url, init) => (init.method === "POST" ? json(201, { replayed: false, run: run() }) : json(200, { items: [] })));
    renderWithClient(<TriagePanel ticket={ticket} />);
    const button = screen.getByRole("button", { name: "Suggest triage" });
    await userEvent.click(button);
    await screen.findByTestId("triage-suggestion");
    await userEvent.click(button);
    await vi.waitFor(() => expect(calls.filter((c) => c.init.method === "POST")).toHaveLength(2));
    const keys = calls.filter((c) => c.init.method === "POST").map((c) => (c.init.headers as Record<string, string>)["Idempotency-Key"]);
    expect(keys[0]).not.toBe(keys[1]);
  });

  it("fails loudly with the run details when the API returns TRIAGE_FAILED", async () => {
    const failed = run({ status: "failed", failureKind: "invalid_output", result: null });
    mockFetch((_url, init) =>
      init.method === "POST"
        ? json(502, { error: { code: "TRIAGE_FAILED", message: "Triage failed: invalid_output after 2 attempt(s)", details: { replayed: false, run: failed } } })
        : json(200, { items: [failed] }),
    );
    renderWithClient(<TriagePanel ticket={ticket} />);
    await userEvent.click(screen.getByRole("button", { name: "Suggest triage" }));

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Triage failed: invalid_output after 2 attempt(s)");
    expect(alert).toHaveTextContent("run #11");
    expect(screen.queryByTestId("triage-suggestion")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Apply suggestion" })).not.toBeInTheDocument();
  });
});
