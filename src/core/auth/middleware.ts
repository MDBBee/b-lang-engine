import { Request, Response, NextFunction } from "express"
import { eq, sql } from "drizzle-orm"
import { auth } from "./auth.js"
import { fromNodeHeaders } from "better-auth/node"
import { testingControlsAvailable, env } from "../config.js"
import { runtimeFlags } from "../runtime-flags.js"
import { db } from "../database/index.js"
import { user as userTable } from "../database/schema.js"

export interface AuthRequest extends Request {
  user?: {
    id: string
    email: string
    name?: string | null
    image?: string | null
    role?: string | null
  }
}

type BypassUser = NonNullable<AuthRequest["user"]>

let bypassUser: BypassUser | null = null

async function testUser(): Promise<BypassUser | null> {
  if (bypassUser) return bypassUser
  if (!env.TEST_USER_EMAIL) return null

  const [row] = await db
    .select({
      id: userTable.id,
      email: userTable.email,
      name: userTable.name,
      image: userTable.image,
      role: userTable.role,
    })
    .from(userTable)
    .where(eq(sql`lower(${userTable.email})`, env.TEST_USER_EMAIL.trim().toLowerCase()))
    .limit(1)

  if (!row) {
    console.error(
      `[auth] TEST_USER_EMAIL="${env.TEST_USER_EMAIL}" matches no account; authentication stays required.`,
    )
    return null
  }

  bypassUser = row
  return bypassUser
}

export async function requireAuth(req: AuthRequest, res: Response, next: NextFunction) {
  if (testingControlsAvailable) {
    const { authBypassEnabled } = await runtimeFlags()
    if (authBypassEnabled) {
      const actingAs = await testUser()
      if (actingAs) {
        req.user = actingAs
        return next()
      }
    }
  }

  return requireSessionAuth(req, res, next)
}

export async function requireSessionAuth(req: AuthRequest, res: Response, next: NextFunction) {
  const session = await auth.api.getSession({
    headers: fromNodeHeaders(req.headers),
  })

  if (!session) {
    return res.status(401).json({
      error: "Unauthorized",
      code: "UNAUTHORIZED",
    })
  }

  req.user = session.user
  next()
}

export function requireAdmin(req: AuthRequest, res: Response, next: NextFunction) {
  if (req.user?.role !== "admin") {
    return res.status(403).json({
      error: "Admin access required",
      code: "FORBIDDEN",
    })
  }

  next()
}

export function requirePro(req: AuthRequest, res: Response, next: NextFunction) {
  const role = req.user?.role
  if (role !== "pro" && role !== "admin") {
    return res.status(403).json({
      error: "YKI exam is part of the Pro account. Upgrade to Pro to use it.",
      code: "PRO_REQUIRED",
    })
  }

  next()
}
