import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestEnv, type TestEnv } from "./helpers.js";

let env: TestEnv;
beforeAll(async () => {
  env = await createTestEnv();
});
afterAll(() => env.close());

describe("auth", () => {
  it("logs in the demo user and returns a token + user", async () => {
    const res = await request(env.app).post("/api/auth/login").send({ email: "demo@example.com", password: "demo-password" });
    expect(res.status).toBe(200);
    expect(res.body.user).toEqual({ id: 1, email: "demo@example.com", name: "Demo Agent" });
    expect(res.body.token).toMatch(/^ey/);
  });

  it("rejects a wrong password with the standard error shape", async () => {
    const res = await request(env.app).post("/api/auth/login").send({ email: "demo@example.com", password: "nope" });
    expect(res.status).toBe(401);
    expect(res.body).toEqual({ error: { code: "UNAUTHORIZED", message: "Invalid email or password" } });
  });

  it("validates the login body", async () => {
    const res = await request(env.app).post("/api/auth/login").send({ email: "not-an-email" });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe("VALIDATION_ERROR");
    expect(res.body.error.details.map((d: { path: string }) => d.path).sort()).toEqual(["email", "password"]);
  });

  it("protects ticket routes", async () => {
    const none = await request(env.app).get("/api/tickets");
    expect(none.status).toBe(401);
    expect(none.body.error.code).toBe("UNAUTHORIZED");
    const bad = await request(env.app).get("/api/tickets").set("Authorization", "Bearer not.a.jwt");
    expect(bad.status).toBe(401);
  });

  it("returns the current user from /me", async () => {
    const res = await request(env.app).get("/api/auth/me").set("Authorization", `Bearer ${env.token}`);
    expect(res.body.user.email).toBe("demo@example.com");
  });

  it("answers malformed JSON and unknown routes with the same error shape", async () => {
    const bad = await request(env.app).post("/api/auth/login").set("content-type", "application/json").send("{oops");
    expect(bad.status).toBe(400);
    expect(bad.body.error.code).toBe("INVALID_JSON");
    const missing = await request(env.app).get("/api/nope");
    expect(missing.status).toBe(404);
    expect(missing.body.error.code).toBe("NOT_FOUND");
  });
});
