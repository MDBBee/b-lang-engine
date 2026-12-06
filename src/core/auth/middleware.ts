import { Request, Response, NextFunction } from "express";
import { eq } from "drizzle-orm";
import { auth } from "./auth.js";
import { fromNodeHeaders } from "better-auth/node";
import { authBypassAvailable, env } from "../config.js";
import { runtimeFlags } from "../runtime-flags.js";
import { db } from "../database/index.js";
import { user as userTable } from "../database/schema.js";

export interface AuthRequest extends Request {
  user?: {
    id: string;
    email: string;
    name?: string | null;
    image?: string | null;
    role?: string | null;
  };
}

type BypassUser = NonNullable<AuthRequest["user"]>;

/**
 * The real user that load-test requests act as, looked up once and kept.
 *
 * A real row, not a synthetic object: `jobs.userId` and the content tables are foreign
 * keys, so an invented id would fail on the first write and make the bypass useless for
 * testing anything that stores something. Its role is read from the database too, so the
 * bypass grants exactly that user's privileges and does not quietly promote anybody.
 */
let bypassUser: BypassUser | null = null;

async function loadTestUser(): Promise<BypassUser | null> {
  if (bypassUser) return bypassUser;
  if (!env.LOAD_TEST_USER_ID) return null;

  const [row] = await db
    .select({
      id: userTable.id,
      email: userTable.email,
      name: userTable.name,
      image: userTable.image,
      role: userTable.role,
    })
    .from(userTable)
    .where(eq(userTable.id, env.LOAD_TEST_USER_ID))
    .limit(1);

  if (!row) {
    console.error(
      `[auth] LOAD_TEST_USER_ID="${env.LOAD_TEST_USER_ID}" matches no user; the bypass stays off.`,
    );
    return null;
  }

  bypassUser = row;
  return bypassUser;
}

/**
 * Requires a signed-in user, unless an admin has switched authentication off for a load
 * test **and** this engine was started in a way that permits that.
 *
 * The bypass is two independent conditions, and both have to hold: `authBypassAvailable`
 * (not production, and `LOAD_TEST_USER_ID` set — an environment fact no request can
 * change) and the stored admin toggle. The environment half is what makes the Settings
 * switch safe to expose: on a production engine it cannot do anything, so a stolen admin
 * session is not a way in.
 *
 * Checked before the session lookup, because skipping that round trip is most of the
 * point — a load test should measure the app, not Better Auth's session query.
 */
export async function requireAuth(req: AuthRequest, res: Response, next: NextFunction) {
  if (authBypassAvailable) {
    const { authBypassEnabled } = await runtimeFlags();
    if (authBypassEnabled) {
      const testUser = await loadTestUser();
      if (testUser) {
        req.user = testUser;
        return next();
      }
      // Configured but unusable. Falling through to the real check is the safe
      // direction: a misconfigured bypass must not become an open door.
    }
  }

  const session = await auth.api.getSession({
    headers: fromNodeHeaders(req.headers),
  });

  if (!session) {
    return res.status(401).json({
      error: "Unauthorized",
      code: "UNAUTHORIZED",
    });
  }

  req.user = session.user;
  next();
}

export function requireAdmin(req: AuthRequest, res: Response, next: NextFunction) {
  if (req.user?.role !== "admin") {
    return res.status(403).json({
      error: "Admin access required",
      code: "FORBIDDEN",
    });
  }

  next();
}
