import { z } from "zod"
import dotenv from "dotenv"

dotenv.config()

const envSchema = z.object({
  DATABASE_URL: z.string().min(1, "DATABASE_URL is required"),
  PORT: z.coerce.number().default(3001),
  NODE_ENV: z.enum(["development", "production", "test"]).default("development"),
  FRONTEND_URL: z.string().default("http://localhost:3000"),
  BETTER_AUTH_SECRET: z.string().optional(),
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
})

export type Env = z.infer<typeof envSchema>

export const env: Env = envSchema.parse(process.env)
