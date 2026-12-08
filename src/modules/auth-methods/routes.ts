/**
 * Which sign-in methods an email address already has.
 *
 * One user row can hold several `account` rows — a `credential` one and a social one per
 * provider — and all of them are real sign-ins for the same person. The sign-in form needs
 * to know which exist before it can say anything useful: Better Auth answers a sign-up for
 * an existing address with a *generic success* (because `requireEmailVerification` is on),
 * and a failed password sign-in is indistinguishable from a wrong password, so neither
 * response can tell a visitor "this email signs in with Google".
 *
 * **It is an account-existence oracle, knowingly.** The same cost the share form already
 * accepts with `RECIPIENT_NOT_FOUND`: naming a person by email is the feature. What it buys
 * is the difference between "wrong password" and "you signed up with Google", which is the
 * whole of the dead end this route exists to remove. It never reveals anything else — no
 * name, no id, no password state beyond "there is one".
 *
 * Public, because nobody is signed in when it is read, and metered by IP for the same
 * reason: it is the one unauthenticated read in the app.
 */
import { Router, type Request, type Response } from "express"
import { eq, sql } from "drizzle-orm"
import { z } from "zod"
import { db } from "../../core/database/index.js"
import { account, user } from "../../core/database/schema.js"
import { consume } from "../../core/http/rate-limit.js"

const router = Router()

/** Looks ups a minute, per IP. Enough for a form, useless for harvesting. */
const LOOKUPS_PER_MINUTE = 20

class AuthMethodsError extends Error {
  constructor(
    message: string,
    public code: string,
    public status: number,
  ) {
    super(message)
    this.name = "AuthMethodsError"
  }
}

const querySchema = z.object({
  email: z.string().trim().email("Enter a valid email address."),
})

router.get("/", async (req: Request, res: Response) => {
  const key = `auth-methods:${req.ip ?? "unknown"}`
  if (!consume(key, LOOKUPS_PER_MINUTE).allowed) {
    throw new AuthMethodsError("Too many lookups. Try again in a minute.", "RATE_LIMITED", 429)
  }

  const { email } = querySchema.parse(req.query)

  // Matched case-insensitively, as `shares/service.ts` does: Better Auth stores the
  // address lower-cased, but a person types it however they like.
  const rows = await db
    .select({ providerId: account.providerId })
    .from(user)
    .leftJoin(account, eq(account.userId, user.id))
    .where(eq(sql`lower(${user.email})`, email.toLowerCase()))

  res.setHeader("cache-control", "no-store")

  if (rows.length === 0) {
    res.json({ exists: false, hasPassword: false, social: [] })
    return
  }

  const providers = rows.map((row) => row.providerId).filter((id): id is string => Boolean(id))
  res.json({
    exists: true,
    hasPassword: providers.includes("credential"),
    social: providers.filter((id) => id !== "credential"),
  })
})

export default router
