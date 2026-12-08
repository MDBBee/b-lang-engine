/**
 * Whether an account is blocked, in one place.
 *
 * A leaf: it imports the database and the schema and nothing else, so `core/auth/auth.ts`
 * (the sign-in gate) and `modules/users/service.ts` (the admin surface) can both use it
 * without `core/` ever importing a feature module.
 *
 * The block is three states held in two columns — see `schema.ts#user`. Expiry is read
 * against `now()` rather than swept by a timer, so an idle app still does no work; the
 * stale row is cleared opportunistically when that account next tries to sign in.
 */
import { eq } from "drizzle-orm"
import { db } from "../database/index.js"
import { user } from "../database/schema.js"

export type BlockFields = { blockedAt: Date | null; blockedUntil: Date | null }

/** In force now: blocked, and either indefinitely or with time still to run. */
export function isBlocked(row: BlockFields): boolean {
  if (!row.blockedAt) return false
  return row.blockedUntil === null || row.blockedUntil.getTime() > Date.now()
}

/**
 * The block on one account, for the sign-in gate.
 *
 * An expired block is cleared here, which is the only place it can be: this runs on the
 * first thing a blocked person does when their time is up, so the row tidies itself
 * without anything polling the table.
 */
export async function blockStatus(
  userId: string,
): Promise<{ blocked: boolean; until: Date | null }> {
  const [row] = await db
    .select({ blockedAt: user.blockedAt, blockedUntil: user.blockedUntil })
    .from(user)
    .where(eq(user.id, userId))
    .limit(1)
  if (!row || !row.blockedAt) return { blocked: false, until: null }

  if (isBlocked(row)) return { blocked: true, until: row.blockedUntil }

  await db.update(user).set({ blockedAt: null, blockedUntil: null }).where(eq(user.id, userId))
  return { blocked: false, until: null }
}
