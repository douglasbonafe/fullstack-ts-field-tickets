import { describe, expect, it } from "vitest";
import { hashPassword, verifyPassword } from "../../src/auth/password.js";
import { createTokenService } from "../../src/auth/jwt.js";
import { loadConfig } from "../../src/config.js";

describe("passwords", () => {
  it("hashes with a random salt and verifies", async () => {
    const a = await hashPassword("s3cret");
    const b = await hashPassword("s3cret");
    expect(a).not.toBe(b);
    expect(await verifyPassword("s3cret", a)).toBe(true);
    expect(await verifyPassword("wrong", a)).toBe(false);
    expect(await verifyPassword("s3cret", "garbage")).toBe(false);
  });
});

describe("tokens", () => {
  const user = { id: 7, email: "a@example.com", name: "A" };
  it("round-trips a user", async () => {
    const t = createTokenService("x".repeat(32));
    expect(await t.verify(await t.sign(user))).toEqual(user);
  });
  it("rejects a token signed with another secret", async () => {
    const token = await createTokenService("x".repeat(32)).sign(user);
    await expect(createTokenService("y".repeat(32)).verify(token)).rejects.toThrow();
  });
});

describe("config", () => {
  it("defaults to the offline fake provider and in-memory PGlite", () => {
    const c = loadConfig({});
    expect(c.llmProvider).toBe("fake");
    expect(c.databaseUrl).toBeUndefined();
    expect(c.fakeScript).toEqual(["ok"]);
  });
  it("parses a fake failure script and rejects unknown modes", () => {
    expect(loadConfig({ FAKE_LLM_SCRIPT: "timeout, malformed_json,ok" }).fakeScript).toEqual(["timeout", "malformed_json", "ok"]);
    expect(() => loadConfig({ FAKE_LLM_SCRIPT: "explode" })).toThrow();
  });
  it("requires JWT_SECRET in production", () => {
    expect(() => loadConfig({ NODE_ENV: "production" })).toThrow(/JWT_SECRET/);
  });
});
