import { z } from "zod";

const FAKE_MODES = [
  "ok",
  "timeout",
  "malformed_json",
  "schema_mismatch",
  "no_tool_call",
  "wrong_tool",
  "error_503",
  "error_401",
] as const;
export const FakeMode = z.enum(FAKE_MODES);
export type FakeMode = z.infer<typeof FakeMode>;

const DEV_JWT_SECRET = "dev-only-secret-change-me-dev-only-secret";

const EnvSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  PORT: z.coerce.number().int().positive().default(3001),
  JWT_SECRET: z.string().min(32).optional(),
  DATABASE_URL: z.string().optional(),
  PGLITE_DATA_DIR: z.string().optional(),
  SEED_DEMO: z.enum(["true", "false"]).default("true"),
  LOG_LEVEL: z.enum(["info", "silent"]).default("info"),
  LLM_PROVIDER: z.enum(["fake", "anthropic"]).default("fake"),
  ANTHROPIC_MODEL: z.string().default("claude-sonnet-5-5"),
  FAKE_LLM_SCRIPT: z
    .string()
    .default("ok")
    .transform((s) => s.split(",").map((m) => m.trim()).filter(Boolean))
    .pipe(z.array(FakeMode).min(1)),
  FAKE_LLM_LATENCY_MS: z.coerce.number().int().min(0).default(300),
  TRIAGE_TIMEOUT_MS: z.coerce.number().int().positive().default(8000),
  TRIAGE_MAX_TRANSPORT_RETRIES: z.coerce.number().int().min(0).max(5).default(2),
  TRIAGE_BACKOFF_BASE_MS: z.coerce.number().int().min(0).default(250),
});

export interface AppConfig {
  nodeEnv: "development" | "test" | "production";
  port: number;
  jwtSecret: string;
  databaseUrl: string | undefined;
  pgliteDataDir: string | undefined;
  seedDemo: boolean;
  logLevel: "info" | "silent";
  llmProvider: "fake" | "anthropic";
  anthropicModel: string;
  fakeScript: FakeMode[];
  fakeLatencyMs: number;
  triage: { timeoutMs: number; maxTransportRetries: number; backoffBaseMs: number };
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const e = EnvSchema.parse(env);
  if (e.NODE_ENV === "production" && !e.JWT_SECRET) {
    throw new Error("JWT_SECRET (32+ chars) is required when NODE_ENV=production");
  }
  return {
    nodeEnv: e.NODE_ENV,
    port: e.PORT,
    jwtSecret: e.JWT_SECRET ?? DEV_JWT_SECRET,
    databaseUrl: e.DATABASE_URL || undefined,
    pgliteDataDir: e.PGLITE_DATA_DIR || undefined,
    seedDemo: e.SEED_DEMO === "true",
    logLevel: e.LOG_LEVEL,
    llmProvider: e.LLM_PROVIDER,
    anthropicModel: e.ANTHROPIC_MODEL,
    fakeScript: e.FAKE_LLM_SCRIPT,
    fakeLatencyMs: e.FAKE_LLM_LATENCY_MS,
    triage: {
      timeoutMs: e.TRIAGE_TIMEOUT_MS,
      maxTransportRetries: e.TRIAGE_MAX_TRANSPORT_RETRIES,
      backoffBaseMs: e.TRIAGE_BACKOFF_BASE_MS,
    },
  };
}
