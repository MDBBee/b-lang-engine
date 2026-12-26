import { eq } from "drizzle-orm"
import { db } from "../database/index.js"
import { user } from "../database/schema.js"

export type BlockFields = { blockedAt: Date | null; blockedUntil: Date | null }

export function isBlocked(row: BlockFields): boolean {
  if (!row.blockedAt) return false
  return row.blockedUntil === null || row.blockedUntil.getTime() > Date.now()
}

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
