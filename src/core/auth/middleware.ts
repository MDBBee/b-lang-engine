import { Request, Response, NextFunction } from "express"
import { eq, sql } from "drizzle-orm"
import { auth } from "./auth.js"
import { fromNodeHeaders } from "better-auth/node"
import { testingControlsAvailable, env } from "../config.js"
import { runtimeFlags } from "../runtime-flags.js"
import { db } from "../database/index.js"
import { user as userTable } from "../database/schema.js"
import { isProOrAdmin } from "./roles.js"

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

/**
 * The real user that test requests act as, looked up once by email and kept.
 *
 * A real row, not a synthetic object: `jobs.userId` and the content tables are foreign
 * keys, so an invented user would fail on the first write and make the bypass useless for
 * testing anything that stores something. Its role is read from the database too, so the
 * bypass grants exactly that user's privileges and does not quietly promote anybody.
 */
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
    // Case-insensitive, matching how `shares/service.ts` resolves a recipient: an address
    // typed into an env file should not have to match the stored casing.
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

/**
 * Requires a signed-in user, unless an admin has switched authentication off for testing
 * **and** this engine was started in a way that permits that.
 *
 * The bypass is two independent conditions, and both have to hold:
 * `testingControlsAvailable` (`NODE_ENV=test` and `TEST_USER_EMAIL` set — an environment
 * fact no request can change) and the stored admin toggle. The environment half is what
 * makes the Settings switch safe to expose: on an ordinary engine it cannot do anything,
 * so a stolen admin session is not a way in.
 *
 * Checked before the session lookup, because skipping that round trip is most of the
 * point — a test should measure the app, not Better Auth's session query.
 *
 * Use `requireSessionAuth` instead for anything that must know who is *really* calling.
 */
export async function requireAuth(req: AuthRequest, res: Response, next: NextFunction) {
  if (testingControlsAvailable) {
    const { authBypassEnabled } = await runtimeFlags()
    if (authBypassEnabled) {
      const actingAs = await testUser()
      if (actingAs) {
        req.user = actingAs
        return next()
      }
      // Configured but unusable. Falling through to the real check is the safe
      // direction: a misconfigured bypass must not become an open door.
    }
  }

  return requireSessionAuth(req, res, next)
}

/**
 * Requires a real signed-in session, and never substitutes the test user.
 *
 * This exists for the switches themselves. `requireAuth` sets `req.user` to the test user
 * *before* consulting the session, so while the bypass is on every request — including an
 * admin's — arrives as that user. For the two routes that read and write these flags that
 * is the wrong answer twice over: if the test account is not an admin, the real admin is
 * met with 403 and **cannot turn the bypass back off from the UI**; if it is an admin,
 * then any anonymous request may flip the switches. Both are avoided by authenticating
 * the session here regardless of the flags.
 */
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

/**
 * Requires `pro` or `admin`. Must follow `requireAuth`, as `requireAdmin` does, since it
 * reads the role off the authenticated user.
 *
 * Separate from `requireAdmin` rather than a relaxation of it: the routes behind this are
 * ones a paying learner may use, and an admin passes only because the roles are a ladder.
 */
export function requireProOrAdmin(req: AuthRequest, res: Response, next: NextFunction) {
  if (!isProOrAdmin(req.user?.role)) {
    return res.status(403).json({
      error: "This feature is available to Pro accounts.",
      code: "PRO_REQUIRED",
    })
  }

  next()
}
