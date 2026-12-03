import express, { type Express } from "express";
import type { Kysely } from "kysely";
import type { Database } from "./db/schema.js";
import { createTokenService, requireAuth } from "./auth/jwt.js";
import { errorHandler, notFoundRoute } from "./http/errors.js";
import type { Logger } from "./logger.js";
import { authRouter } from "./routes/auth.js";
import { ticketsRouter } from "./routes/tickets.js";
import type { LlmProvider } from "./triage/provider.js";
import type { ReliabilityOptions } from "./triage/reliability.js";
import { createTriageService } from "./triage/service.js";

export interface AppDeps {
  db: Kysely<Database>;
  provider: LlmProvider;
  logger: Logger;
  jwtSecret: string;
  reliability?: Partial<ReliabilityOptions>;
}

export function createApp(deps: AppDeps): Express {
  const app = express();
  app.disable("x-powered-by");
  app.use(express.json({ limit: "100kb" }));

  const tokens = createTokenService(deps.jwtSecret);
  const triage = createTriageService({
    db: deps.db,
    provider: deps.provider,
    logger: deps.logger,
    reliability: deps.reliability ?? {},
  });

  app.get("/api/health", (_req, res) => {
    res.json({ ok: true, provider: deps.provider.name, model: deps.provider.model });
  });
  app.use("/api/auth", authRouter(deps.db, tokens));
  app.use("/api/tickets", requireAuth(tokens), ticketsRouter(deps.db, triage));

  app.use(notFoundRoute);
  app.use(errorHandler(deps.logger));
  return app;
}
