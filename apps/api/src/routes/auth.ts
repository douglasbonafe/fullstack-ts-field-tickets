import { Router } from "express";
import type { Kysely } from "kysely";
import { LoginInput } from "@ft/shared";
import type { Database } from "../db/schema.js";
import { verifyPassword } from "../auth/password.js";
import { currentUser, requireAuth, type TokenService } from "../auth/jwt.js";
import { AppError } from "../http/errors.js";

export function authRouter(db: Kysely<Database>, tokens: TokenService): Router {
  const r = Router();

  r.post("/login", async (req, res) => {
    const { email, password } = LoginInput.parse(req.body);
    const row = await db
      .selectFrom("users")
      .select(["id", "email", "name", "password_hash"])
      .where("email", "=", email.toLowerCase())
      .executeTakeFirst();
    // Same message for unknown email and wrong password.
    if (!row || !(await verifyPassword(password, row.password_hash))) {
      throw new AppError(401, "UNAUTHORIZED", "Invalid email or password");
    }
    const user = { id: row.id, email: row.email, name: row.name };
    res.json({ token: await tokens.sign(user), user });
  });

  r.get("/me", requireAuth(tokens), (req, res) => {
    res.json({ user: currentUser(req) });
  });

  return r;
}
