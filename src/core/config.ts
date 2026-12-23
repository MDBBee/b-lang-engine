import { z } from "zod"
import dotenv from "dotenv"
import { cookieDomainFor, parseOrigins, pickOrigin } from "./origins.js"

dotenv.config()

const envSchema = z.object({
  DATABASE_URL: z.string().min(1, "DATABASE_URL is required"),
  /**
   * `host:port/route` of Neon's wsproxy, with no protocol, so the serverless driver can
   * reach a local Postgres. Development only; `database/index.ts` ignores it in
   * production. See DATA_TRANSFER.md at the project root.
   */
  DATABASE_WS_PROXY: z.string().optional(),
  PORT: z.coerce.number().default(3001),
  NODE_ENV: z.enum(["development", "production", "test"]).default("development"),
  /** Comma-separated: every origin the view is served from. See `core/origins.ts`. */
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
  /** Comma-separated: every origin this engine is reachable at. */
  ENGINE_PUBLIC_URL: z.string().optional(),
  COOKIE_DOMAIN: z.string().optional(),
  /**
   * Directory *containing* `ocria-nano/`, the OCR model `core/extract/liteparse.ts`
   * parses with. Read by the parser straight from the environment, so this schema entry
   * exists to declare it rather than to pass it on - but anything absent from the schema
   * is invisible to the app, which is why it is here. Unset, the parser looks in
   * LOCALAPPDATA or HOME, which is right for a developer machine and wrong in a container.
   */
  LITEPARSE_MODEL_DIR: z.string().optional(),
  /**
   * How many documents may be extracted at once, each in its own worker process.
   *
   * This is the app's largest memory lever and the default is deliberately the cautious
   * end of it. Measured in the production image with `docker stats`, three uploads
   * arriving together: **1 worker peaks at 439 MiB and takes 25.5s; 2 peak at 705 MiB and
   * take 18.2s.** So the second worker buys 7 seconds on simultaneous uploads and costs
   * 266 MiB, and an instance that cannot spare that is killed outright - taking
   * authentication and every other route down with extraction, since the queue is
   * in-process. Raise it once the instance's memory is known.
   */
  LITEPARSE_POOL_SIZE: z.coerce.number().int().min(1).max(8).default(1),
  TTS_MODEL_DIR: z.string().default("models/vits-piper-fi_FI-harri-medium-int8"),
  // The bundled Whisper weights. Only read when an admin selects the local transcriber,
  // which is what keeps a deployment without them working normally.
  STT_MODEL_DIR: z.string().default("models/sherpa-onnx-whisper-small"),
  TTS_THREADS: z.coerce.number().int().min(1).max(8).default(2),
  TTS_CONCURRENCY: z.coerce.number().int().min(1).max(32).default(2),
  JOB_CONCURRENCY: z.coerce.number().int().min(1).max(64).default(12),
  RATE_LIMIT_PER_MINUTE: z.coerce.number().int().min(1).max(10_000).default(20),
})

export type Env = z.infer<typeof envSchema>

export const env: Env = envSchema.parse(process.env)

/** Every origin the view is served from, and every one this engine answers at. */
export const frontendOrigins: string[] = parseOrigins(env.FRONTEND_URL, "http://localhost:3000")
export const engineOrigins: string[] = parseOrigins(
  env.ENGINE_PUBLIC_URL,
  `http://localhost:${env.PORT}`,
)

/**
 * The single origin for the two things that can only have one: Better Auth's `baseURL`
 * (which is also the host in a password-reset email) and the OAuth `redirect_uri` sent to
 * Google and GitHub. Public in production, localhost otherwise.
 */
export const frontendOrigin: string = pickOrigin(frontendOrigins, env.NODE_ENV)
export const engineOrigin: string = pickOrigin(engineOrigins, env.NODE_ENV)

/**
 * The `Domain` for Better Auth's cookies, or null to let the browser scope them to the
 * host that set them. Applied only when this engine's own host is that domain or a
 * subdomain of it — see `cookieDomainFor`, which explains why a mismatch is not a
 * harmless no-op but throws every cookie away.
 */
export const cookieDomain: string | null = cookieDomainFor(env.COOKIE_DOMAIN, engineOrigin)

if (env.COOKIE_DOMAIN && !cookieDomain) {
  // Warned rather than thrown: a laptop with the production .env copied over is the
  // common case, and it now works. But it is said out loud, because the failure it
  // replaces — a sign-in that succeeds and then asks to sign in again — looks like
  // anything but a cookie attribute.
  console.warn(
    `[auth] COOKIE_DOMAIN="${env.COOKIE_DOMAIN}" does not match this engine at ${engineOrigin}, ` +
      `so it is ignored and cookies are scoped to the host that sets them. ` +
      `A browser discards any cookie whose Domain is not the host it is talking to. ` +
      `If this is production, set ENGINE_PUBLIC_URL to the engine's public origin.`,
  )
}

/**
 * Everything allowed to call this engine from a browser: the CORS list, Better Auth's
 * `trustedOrigins` and the cross-site write guard all read this one value, so they cannot
 * disagree.
 */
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
