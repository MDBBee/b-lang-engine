import { Router, type Request, type Response } from "express"
import { eq, sql } from "drizzle-orm"
import { z } from "zod"
import { db } from "../../core/database/index.js"
import { account, user } from "../../core/database/schema.js"
import { consume } from "../../core/http/rate-limit.js"

const router = Router()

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
