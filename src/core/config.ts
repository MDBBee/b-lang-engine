import { z } from "zod"
import dotenv from "dotenv"
import { cookieDomainFor, parseOrigins, pickOrigin } from "./origins.js"

dotenv.config()

const envSchema = z.object({
  DATABASE_URL: z.string().min(1, "DATABASE_URL is required"),
  DATABASE_WS_PROXY: z.string().optional(),
  PORT: z.coerce.number().default(3001),
  NODE_ENV: z.enum(["development", "production", "test"]).default("development"),
  FRONTEND_URL: z.string().default("http://localhost:3000"),
  BETTER_AUTH_SECRET: z.string().optional(),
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
  TRUST_PROXY: z
    .enum(["true", "false"])
    .default("false")
    .transform((v) => v === "true"),
  ENGINE_PUBLIC_URL: z.string().optional(),
  COOKIE_DOMAIN: z.string().optional(),
  LITEPARSE_MODEL_DIR: z.string().optional(),
  LITEPARSE_POOL_SIZE: z.coerce.number().int().min(1).max(8).default(1),
  TTS_MODEL_DIR: z.string().default("models/vits-piper-fi_FI-harri-medium-int8"),
  STT_MODEL_DIR: z.string().default("models/sherpa-onnx-orukeet-v0.1.0-int8"),
  TTS_THREADS: z.coerce.number().int().min(1).max(8).default(2),
  TTS_CONCURRENCY: z.coerce.number().int().min(1).max(32).default(2),
  JOB_CONCURRENCY: z.coerce.number().int().min(1).max(64).default(12),
  RATE_LIMIT_PER_MINUTE: z.coerce.number().int().min(1).max(10_000).default(20),
})

export type Env = z.infer<typeof envSchema>

export const env: Env = envSchema.parse(process.env)

export const frontendOrigins: string[] = parseOrigins(env.FRONTEND_URL, "http://localhost:3000")
export const engineOrigins: string[] = parseOrigins(
  env.ENGINE_PUBLIC_URL,
  `http://localhost:${env.PORT}`,
)

export const frontendOrigin: string = pickOrigin(frontendOrigins, env.NODE_ENV)
export const engineOrigin: string = pickOrigin(engineOrigins, env.NODE_ENV)

export const cookieDomain: string | null = cookieDomainFor(env.COOKIE_DOMAIN, engineOrigin)

if (env.COOKIE_DOMAIN && !cookieDomain) {
  console.warn(
    `[auth] COOKIE_DOMAIN="${env.COOKIE_DOMAIN}" does not match this engine at ${engineOrigin}, ` +
      `so it is ignored and cookies are scoped to the host that sets them. ` +
      `A browser discards any cookie whose Domain is not the host it is talking to. ` +
      `If this is production, set ENGINE_PUBLIC_URL to the engine's public origin.`,
  )
}

export const allowedOrigins: string[] = [...new Set([...frontendOrigins, ...engineOrigins])]

export const testingControlsAvailable: boolean =
  env.NODE_ENV === "test" && Boolean(env.TEST_USER_EMAIL)

if (env.NODE_ENV === "production" && !env.BETTER_AUTH_SECRET) {
  throw new Error(
    "BETTER_AUTH_SECRET is required in production. Generate one with `openssl rand -base64 32`.",
  )
}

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
