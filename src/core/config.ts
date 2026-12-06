import { z } from "zod"
import dotenv from "dotenv"

dotenv.config()

const envSchema = z.object({
  DATABASE_URL: z.string().min(1, "DATABASE_URL is required"),
  PORT: z.coerce.number().default(3001),
  NODE_ENV: z.enum(["development", "production", "test"]).default("development"),
  FRONTEND_URL: z.string().default("http://localhost:3000"),
  /**
   * Signs session cookies and tokens.
   *
   * Required in production, and checked here rather than left to Better Auth. Without a
   * value Better Auth falls back to a secret published in its own source and throws at
   * boot when `NODE_ENV=production` — correct, but the failure arrives from inside a
   * dependency, which is the one thing this schema exists to prevent. In development the
   * fallback is silent, so a missing value is also worth saying out loud.
   *
   * Length is **not** enforced by this schema. 32 characters is Better Auth's advice
   * (`openssl rand -base64 32`) and a shorter one is warned about below — but failing to
   * parse on it would refuse to start an engine whose secret is merely weak, including in
   * development, which is a worse outcome than saying so loudly. Absence in production is
   * the condition genuinely worth refusing, and that is checked separately.
   */
  BETTER_AUTH_SECRET: z.string().optional(),
  /**
   * The user every request acts as while authentication is switched off, by email.
   *
   * This is the gate on the whole bypass, and it is an environment variable on purpose:
   * the admin toggle in Settings can only turn off something this has already made
   * available, so a stolen admin session cannot open an engine that was deployed
   * without it. It names a real account, because `jobs.userId` and friends are foreign
   * keys — a synthetic user would fail on the first write.
   *
   * An email rather than an id: it is the one identifier a person can read off their own
   * screen and type correctly, and the id is a 32-character string nobody has to hand.
   * Matched case-insensitively, as `shares/service.ts` does.
   *
   * Never set this in production. `testingControlsAvailable` below refuses it there
   * anyway, and the engine throws on boot rather than starting.
   */
  TEST_USER_EMAIL: z.string().min(1).optional(),
  EMAIL_FROM: z.string().default("noreply@yourdomain.com"),
  GOOGLE_CLIENT_ID: z.string().optional(),
  GOOGLE_CLIENT_SECRET: z.string().optional(),
  GITHUB_CLIENT_ID: z.string().optional(),
  GITHUB_CLIENT_SECRET: z.string().optional(),
  RESEND_API_KEY: z.string().optional(),
  AWS_ACCESS_KEY_ID: z.string().optional(),
  AWS_SECRET_ACCESS_KEY: z.string().optional(),
  AWS_REGION: z.string().optional(),
  AWS_S3_BUCKET: z.string().optional(),
  AWS_S3_PREFIX: z.string().default("my-private-apps"),
  OPENROUTER_API_KEY: z.string().optional(),
  CORS_EXTRA_ORIGINS: z.string().optional(),
  TRUST_PROXY: z.enum(["true", "false"]).default("false").transform((v) => v === "true"),
  /** Public URL where admins can reach this engine (for the hosted /device page). */
  ENGINE_PUBLIC_URL: z.string().optional(),
  /** Where the bundled Finnish Piper voice lives, relative to the engine's cwd. */
  TTS_MODEL_DIR: z.string().default("models/vits-piper-fi_FI-harri-medium-int8"),
  /** Threads the voice may use. Two keeps synthesis quick without starving the API. */
  TTS_THREADS: z.coerce.number().int().min(1).max(8).default(2),
  /**
   * How many model-backed generations may run at once.
   *
   * These jobs wait on OpenRouter rather than burning CPU, so the ceiling is memory and
   * the model's own rate limit, not cores. Raise it if generations queue up; lower it if
   * free-tier models start returning 429 in bursts.
   */
  JOB_CONCURRENCY: z.coerce.number().int().min(1).max(64).default(12),
  /**
   * How many model-backed requests one user may make per minute.
   *
   * These calls are billed per token by OpenRouter, and speech also burns this server's
   * CPU, so an authenticated user in a loop is a cost and an availability problem at
   * once. The limit is per user rather than per IP because every route behind it is
   * authenticated, and a user id cannot be rotated the way a header can.
   */
  RATE_LIMIT_PER_MINUTE: z.coerce.number().int().min(1).max(10_000).default(20),
})

export type Env = z.infer<typeof envSchema>

export const env: Env = envSchema.parse(process.env)

/**
 * Whether the testing switches — rate limiting and authentication — may be used at all on
 * this deployment.
 *
 * Two independent conditions, both required: `NODE_ENV=test`, and `TEST_USER_EMAIL`
 * naming a real account. The Settings toggles are only ever allowed to choose *within*
 * this — they cannot grant it. That split is the whole safety argument: the switches an
 * admin can reach do nothing on an ordinary engine, so compromising an admin account
 * neither gets anybody past the front door nor lifts the spend ceiling.
 *
 * `NODE_ENV=test` rather than merely "not production", because relaxing a protection
 * should take a deliberately named environment and not simply the absence of the riskiest
 * one — a development or staging engine still holds somebody's real data and bills a real
 * account for every model call.
 */
export const testingControlsAvailable: boolean =
  env.NODE_ENV === "test" && Boolean(env.TEST_USER_EMAIL)

if (env.NODE_ENV === "production" && !env.BETTER_AUTH_SECRET) {
  throw new Error(
    "BETTER_AUTH_SECRET is required in production. Generate one with `openssl rand -base64 32`.",
  )
}

// Said here rather than left to Better Auth, which warns from inside a dependency where
// it is easy to miss. Not fatal: a weak secret still works, and refusing to boot over it
// would be a worse trade in development than making the problem visible.
if (env.BETTER_AUTH_SECRET && env.BETTER_AUTH_SECRET.length < 32) {
  console.warn(
    `[config] BETTER_AUTH_SECRET is ${env.BETTER_AUTH_SECRET.length} characters; 32 or more is advised. Generate one with \`openssl rand -base64 32\`.`,
  )
}

if (!env.BETTER_AUTH_SECRET) {
  console.warn(
    "[config] BETTER_AUTH_SECRET is not set. Better Auth will fall back to a secret published in its own source — fine for local work, and refused in production.",
  )
}

if (env.NODE_ENV === "production" && env.TEST_USER_EMAIL) {
  throw new Error(
    "TEST_USER_EMAIL is set in production. It disables authentication and must never be deployed; remove it.",
  )
}
