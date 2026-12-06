import { z } from 'zod';
import dotenv from 'dotenv';

dotenv.config();

const envSchema = z.object({
  DATABASE_URL: z.string().min(1, 'DATABASE_URL is required'),
  PORT: z.coerce.number().default(3001),
  NODE_ENV: z
    .enum(['development', 'production', 'test'])
    .default('development'),
  FRONTEND_URL: z.string().default('http://localhost:3000'),
  BETTER_AUTH_SECRET: z.string().optional(),
  TEST_USER_EMAIL: z.string().min(1).optional(),
  EMAIL_FROM: z.string().default('noreply@yourdomain.com'),
  GOOGLE_CLIENT_ID: z.string().optional(),
  GOOGLE_CLIENT_SECRET: z.string().optional(),
  GITHUB_CLIENT_ID: z.string().optional(),
  GITHUB_CLIENT_SECRET: z.string().optional(),
  RESEND_API_KEY: z.string().optional(),
  AWS_ACCESS_KEY_ID: z.string().optional(),
  AWS_SECRET_ACCESS_KEY: z.string().optional(),
  AWS_REGION: z.string().optional(),
  AWS_S3_BUCKET: z.string().optional(),
  AWS_S3_PREFIX: z.string().default('my-private-apps'),
  OPENROUTER_API_KEY: z.string().optional(),
  CORS_EXTRA_ORIGINS: z.string().optional(),
  TRUST_PROXY: z
    .enum(['true', 'false'])
    .default('false')
    .transform((v) => v === 'true'),
  ENGINE_PUBLIC_URL: z.string().optional(),
  COOKIE_DOMAIN: z.string().optional(),
  TTS_MODEL_DIR: z
    .string()
    .default('models/vits-piper-fi_FI-harri-medium-int8'),
  TTS_THREADS: z.coerce.number().int().min(1).max(8).default(2),
  JOB_CONCURRENCY: z.coerce.number().int().min(1).max(64).default(12),
  RATE_LIMIT_PER_MINUTE: z.coerce.number().int().min(1).max(10_000).default(20),
});

export type Env = z.infer<typeof envSchema>;

export const env: Env = envSchema.parse(process.env);

export const testingControlsAvailable: boolean =
  env.NODE_ENV === 'test' && Boolean(env.TEST_USER_EMAIL);

if (env.NODE_ENV === 'production' && !env.BETTER_AUTH_SECRET) {
  throw new Error(
    'BETTER_AUTH_SECRET is required in production. Generate one with `openssl rand -base64 32`.',
  );
}

// Said here rather than left to Better Auth, which warns from inside a dependency where
// it is easy to miss. Not fatal: a weak secret still works, and refusing to boot over it
// would be a worse trade in development than making the problem visible.
if (env.BETTER_AUTH_SECRET && env.BETTER_AUTH_SECRET.length < 32) {
  console.warn(
    `[config] BETTER_AUTH_SECRET is ${env.BETTER_AUTH_SECRET.length} characters; 32 or more is advised. Generate one with \`openssl rand -base64 32\`.`,
  );
}

if (!env.BETTER_AUTH_SECRET) {
  console.warn(
    '[config] BETTER_AUTH_SECRET is not set. Better Auth will fall back to a secret published in its own source — fine for local work, and refused in production.',
  );
}

if (env.NODE_ENV === 'production' && env.TEST_USER_EMAIL) {
  throw new Error(
    'TEST_USER_EMAIL is set in production. It disables authentication and must never be deployed; remove it.',
  );
}
