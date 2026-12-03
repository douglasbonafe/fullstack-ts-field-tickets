import { describe, expect, it } from "vitest";
import { api, ApiError, setAuthToken } from "../src/api/client";
import { json, mockFetch } from "./utils";

describe("api client", () => {
  it("parses the shared error shape into ApiError", async () => {
    mockFetch(() => json(404, { error: { code: "NOT_FOUND", message: "Ticket not found" } }));
    const err = await api.getTicket(1).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect(err).toMatchObject({ status: 404, code: "NOT_FOUND", message: "Ticket not found" });
  });

  it("turns a network failure into NETWORK_ERROR", async () => {
    mockFetch(() => {
      throw new TypeError("Failed to fetch");
    });
    await expect(api.getTicket(1)).rejects.toMatchObject({ code: "NETWORK_ERROR", status: 0 });
  });

  it("sends the bearer token and builds list query strings", async () => {
    const calls = mockFetch(() => json(200, { items: [], page: 2, pageSize: 10, total: 0 }));
    setAuthToken("tok");
    await api.listTickets({ status: "open", q: "", page: 2 });
    setAuthToken(null);
    expect(calls[0]!.url).toBe("/api/tickets?status=open&page=2");
    expect((calls[0]!.init.headers as Record<string, string>).authorization).toBe("Bearer tok");
  });
});
