import { Router } from "express";
import { sql, type Kysely } from "kysely";
import { z } from "zod";
import {
  CreateCommentInput,
  CreateTicketInput,
  IdempotencyKey,
  ListTicketsQuery,
  UpdateTicketInput,
  type Comment,
  type Page,
  type Ticket,
  type TicketDetail,
} from "@ft/shared";
import type { Database } from "../db/schema.js";
import { currentUser } from "../auth/jwt.js";
import { notFound } from "../http/errors.js";
import type { createTriageService } from "../triage/service.js";

const IdParam = z.object({ id: z.coerce.number().int().positive() });

function ticketQuery(db: Kysely<Database>) {
  return db
    .selectFrom("tickets as t")
    .innerJoin("users as u", "u.id", "t.created_by")
    .select([
      "t.id",
      "t.title",
      "t.description",
      "t.status",
      "t.priority",
      "t.category",
      "t.created_at",
      "t.updated_at",
      "u.id as author_id",
      "u.name as author_name",
    ]);
}

type TicketRow = Awaited<ReturnType<ReturnType<typeof ticketQuery>["executeTakeFirstOrThrow"]>>;

function toTicket(r: TicketRow): Ticket {
  return {
    id: r.id,
    title: r.title,
    description: r.description,
    status: r.status,
    priority: r.priority,
    category: r.category,
    createdBy: { id: r.author_id, name: r.author_name },
    createdAt: r.created_at.toISOString(),
    updatedAt: r.updated_at.toISOString(),
  };
}

export function ticketsRouter(db: Kysely<Database>, triage: ReturnType<typeof createTriageService>): Router {
  const r = Router();

  async function loadTicket(id: number): Promise<Ticket> {
    const row = await ticketQuery(db).where("t.id", "=", id).executeTakeFirst();
    if (!row) throw notFound("Ticket");
    return toTicket(row);
  }

  r.get("/", async (req, res) => {
    const q = ListTicketsQuery.parse(req.query);
    let base = db.selectFrom("tickets as t");
    if (q.status) base = base.where("t.status", "=", q.status);
    if (q.q) {
      const like = `%${q.q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
      base = base.where((eb) => eb.or([eb("t.title", "ilike", like), eb("t.description", "ilike", like)]));
    }
    const { total } = await base.select(sql<number>`count(*)::int`.as("total")).executeTakeFirstOrThrow();
    const rows = await base
      .innerJoin("users as u", "u.id", "t.created_by")
      .select([
        "t.id",
        "t.title",
        "t.description",
        "t.status",
        "t.priority",
        "t.category",
        "t.created_at",
        "t.updated_at",
        "u.id as author_id",
        "u.name as author_name",
      ])
      .orderBy("t.created_at", "desc")
      .orderBy("t.id", "desc")
      .limit(q.pageSize)
      .offset((q.page - 1) * q.pageSize)
      .execute();
    const page: Page<Ticket> = { items: rows.map(toTicket), page: q.page, pageSize: q.pageSize, total };
    res.json(page);
  });

  r.post("/", async (req, res) => {
    const input = CreateTicketInput.parse(req.body);
    const user = currentUser(req);
    const { id } = await db
      .insertInto("tickets")
      .values({ title: input.title, description: input.description, created_by: user.id })
      .returning("id")
      .executeTakeFirstOrThrow();
    res.status(201).json(await loadTicket(id));
  });

  r.get("/:id", async (req, res) => {
    const { id } = IdParam.parse(req.params);
    const ticket = await loadTicket(id);
    const comments = await db
      .selectFrom("comments as c")
      .innerJoin("users as u", "u.id", "c.author_id")
      .select(["c.id", "c.body", "c.created_at", "u.id as author_id", "u.name as author_name"])
      .where("c.ticket_id", "=", id)
      .orderBy("c.created_at", "asc")
      .orderBy("c.id", "asc")
      .execute();
    const detail: TicketDetail = {
      ...ticket,
      comments: comments.map(
        (c): Comment => ({ id: c.id, body: c.body, author: { id: c.author_id, name: c.author_name }, createdAt: c.created_at.toISOString() }),
      ),
    };
    res.json(detail);
  });

  r.patch("/:id", async (req, res) => {
    const { id } = IdParam.parse(req.params);
    const patch = UpdateTicketInput.parse(req.body);
    const updated = await db
      .updateTable("tickets")
      .set({ ...patch, updated_at: new Date() })
      .where("id", "=", id)
      .returning("id")
      .executeTakeFirst();
    if (!updated) throw notFound("Ticket");
    res.json(await loadTicket(id));
  });

  r.post("/:id/comments", async (req, res) => {
    const { id } = IdParam.parse(req.params);
    const { body } = CreateCommentInput.parse(req.body);
    const user = currentUser(req);
    await loadTicket(id);
    const row = await db
      .insertInto("comments")
      .values({ ticket_id: id, author_id: user.id, body })
      .returning(["id", "body", "created_at"])
      .executeTakeFirstOrThrow();
    const comment: Comment = { id: row.id, body: row.body, author: { id: user.id, name: user.name }, createdAt: row.created_at.toISOString() };
    res.status(201).json(comment);
  });

  r.post("/:id/triage", async (req, res) => {
    const { id } = IdParam.parse(req.params);
    const key = z.object({ "idempotency-key": IdempotencyKey }).parse(req.headers)["idempotency-key"];
    const result = await triage.suggest(id, key, currentUser(req).id);
    res.status(result.replayed ? 200 : 201).json(result);
  });

  r.get("/:id/triage-runs", async (req, res) => {
    const { id } = IdParam.parse(req.params);
    await loadTicket(id);
    res.json({ items: await triage.listRuns(id) });
  });

  return r;
}
