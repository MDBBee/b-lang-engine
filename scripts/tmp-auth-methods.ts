/**
 * Throwaway: runs the `auth-methods` lookup query directly, to separate a SQL fault from
 * the engine's HTTP layer. `pnpm tsx scripts/tmp-auth-methods.ts <email>`
 */
import { eq, sql } from "drizzle-orm"
import { db } from "../src/core/database/index.js"
import { account, user } from "../src/core/database/schema.js"

const email = (process.argv[2] ?? "nobody.here.12345@example.com").toLowerCase()

try {
  const rows = await db
    .select({ providerId: account.providerId })
    .from(user)
    .leftJoin(account, eq(account.userId, user.id))
    .where(eq(sql`lower(${user.email})`, email))

  console.log("rows:", rows)
} catch (error) {
  console.error("query failed:", error)
}

process.exit(0)
