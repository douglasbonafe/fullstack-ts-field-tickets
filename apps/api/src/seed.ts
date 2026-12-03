import type { Kysely } from "kysely";
import type { Database } from "./db/schema.js";
import { hashPassword } from "./auth/password.js";

export const DEMO_USER = { email: "demo@example.com", password: "demo-password", name: "Demo Agent" };

/** Creates the demo login if it does not exist. Returns its id. */
export async function seedDemoUser(db: Kysely<Database>): Promise<number> {
  const existing = await db.selectFrom("users").select("id").where("email", "=", DEMO_USER.email).executeTakeFirst();
  if (existing) return existing.id;
  const row = await db
    .insertInto("users")
    .values({ email: DEMO_USER.email, name: DEMO_USER.name, password_hash: await hashPassword(DEMO_USER.password) })
    .returning("id")
    .executeTakeFirstOrThrow();
  return row.id;
}
