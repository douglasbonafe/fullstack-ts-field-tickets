import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { api, createTestEnv, createTicket, type TestEnv } from "./helpers.js";

let env: TestEnv;
beforeAll(async () => {
  env = await createTestEnv();
});
afterAll(() => env.close());

describe("tickets", () => {
  it("creates a ticket (trimmed, status open, author attached)", async () => {
    const res = await api(env).post("/api/tickets", { title: "  Login loop  ", description: "Redirects back to login forever." });
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({
      title: "Login loop",
      status: "open",
      priority: null,
      category: null,
      createdBy: { id: 1, name: "Demo Agent" },
    });
    expect(new Date(res.body.createdAt).toString()).not.toBe("Invalid Date");
  });

  it("rejects invalid input with field-level details", async () => {
    const res = await api(env).post("/api/tickets", { title: "abc", description: "" });
    expect(res.status).toBe(400);
    expect(res.body.error).toMatchObject({ code: "VALIDATION_ERROR", message: "Request validation failed" });
    expect(res.body.error.details).toEqual(
      expect.arrayContaining([
        { path: "title", message: "Title must be at least 5 characters" },
        { path: "description", message: "Description must be at least 10 characters" },
      ]),
    );
  });

  it("paginates newest first and filters by status and text", async () => {
    for (let i = 1; i <= 12; i++) await createTicket(env, `Bulk ticket ${i}`, `Body for bulk ticket number ${i}.`);
    const p1 = await api(env).get("/api/tickets?pageSize=5&page=1&q=bulk");
    expect(p1.body.total).toBe(12);
    expect(p1.body.items).toHaveLength(5);
    expect(p1.body.items[0].title).toBe("Bulk ticket 12");
    const p3 = await api(env).get("/api/tickets?pageSize=5&page=3&q=bulk");
    expect(p3.body.items.map((t: { title: string }) => t.title)).toEqual(["Bulk ticket 2", "Bulk ticket 1"]);

    const target = p1.body.items[1];
    await api(env).patch(`/api/tickets/${target.id}`, { status: "resolved" });
    const resolved = await api(env).get("/api/tickets?status=resolved");
    expect(resolved.body.items.map((t: { id: number }) => t.id)).toEqual([target.id]);
  });

  it("treats LIKE wildcards in the search text literally", async () => {
    const res = await api(env).get("/api/tickets?q=%25");
    expect(res.status).toBe(200);
    expect(res.body.total).toBe(0);
  });

  it("rejects bad query params", async () => {
    const res = await api(env).get("/api/tickets?pageSize=500&status=bogus");
    expect(res.status).toBe(400);
    expect(res.body.error.details.map((d: { path: string }) => d.path).sort()).toEqual(["pageSize", "status"]);
  });

  it("updates status, priority and category, and validates the patch", async () => {
    const { id } = await createTicket(env);
    const ok = await api(env).patch(`/api/tickets/${id}`, { status: "in_progress", priority: "urgent", category: "bug" });
    expect(ok.status).toBe(200);
    expect(ok.body).toMatchObject({ status: "in_progress", priority: "urgent", category: "bug" });
    expect(new Date(ok.body.updatedAt) >= new Date(ok.body.createdAt)).toBe(true);

    expect((await api(env).patch(`/api/tickets/${id}`, {})).status).toBe(400);
    expect((await api(env).patch(`/api/tickets/${id}`, { status: "done" })).status).toBe(400);
    expect((await api(env).patch(`/api/tickets/${id}`, { owner: "x" })).status).toBe(400);
  });

  it("returns 404 in the standard shape for a missing ticket", async () => {
    const res = await api(env).get("/api/tickets/99999");
    expect(res.status).toBe(404);
    expect(res.body).toEqual({ error: { code: "NOT_FOUND", message: "Ticket not found" } });
    expect((await api(env).get("/api/tickets/abc")).status).toBe(400);
  });

  it("adds comments and returns them with the ticket in order", async () => {
    const { id } = await createTicket(env);
    const c1 = await api(env).post(`/api/tickets/${id}/comments`, { body: "Looking into it." });
    expect(c1.status).toBe(201);
    expect(c1.body).toMatchObject({ body: "Looking into it.", author: { name: "Demo Agent" } });
    await api(env).post(`/api/tickets/${id}/comments`, { body: "Fixed in 1.2.3." });
    const detail = await api(env).get(`/api/tickets/${id}`);
    expect(detail.body.comments.map((c: { body: string }) => c.body)).toEqual(["Looking into it.", "Fixed in 1.2.3."]);
    expect((await api(env).post(`/api/tickets/${id}/comments`, { body: "   " })).status).toBe(400);
    expect((await api(env).post(`/api/tickets/99999/comments`, { body: "hi" })).status).toBe(404);
  });
});
