import { loadConfig } from "./config.js";
import { createDb } from "./db/client.js";
import { migrate } from "./db/migrate.js";
import { createLogger } from "./logger.js";
import { seedDemoUser, DEMO_USER } from "./seed.js";
import { createApp } from "./app.js";
import { FakeProvider } from "./triage/fake-provider.js";
import { AnthropicProvider } from "./triage/anthropic-provider.js";
import type { LlmProvider } from "./triage/provider.js";

const config = loadConfig();
const logger = createLogger(config.logLevel);
const handle = await createDb({ databaseUrl: config.databaseUrl, pgliteDataDir: config.pgliteDataDir });
await migrate(handle.db);
if (config.seedDemo) await seedDemoUser(handle.db);

const provider: LlmProvider =
  config.llmProvider === "anthropic"
    ? new AnthropicProvider(config.anthropicModel)
    : new FakeProvider({ script: config.fakeScript, latencyMs: config.fakeLatencyMs });

const app = createApp({ db: handle.db, provider, logger, jwtSecret: config.jwtSecret, reliability: config.triage });
const server = app.listen(config.port, "127.0.0.1", () => {
  logger.info("api_listening", {
    url: `http://127.0.0.1:${config.port}`,
    db: handle.kind,
    provider: provider.name,
    model: provider.model,
    ...(config.seedDemo ? { demoLogin: `${DEMO_USER.email} / ${DEMO_USER.password}` } : {}),
  });
});

const shutdown = () => {
  server.close(() => void handle.close().then(() => process.exit(0)));
};
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
