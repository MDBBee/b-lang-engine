/**
 * Throwaway: the linking facts for one account.
 *
 * Better Auth attaches a new provider to an existing email only when the provider reports
 * the email verified **and** the local `user.emailVerified` is true
 * (`accountLinking.requireLocalEmailVerified`, default on). So an unverified local row is
 * the whole difference between a social button that works and one that bounces back with
 * `account_not_linked`. `npx tsx scripts/tmp-account-state.ts <email>`
 */
import { eq, sql } from "drizzle-orm"
import { db } from "../src/core/database/index.js"
import { account, user } from "../src/core/database/schema.js"

const email = (process.argv[2] ?? "").toLowerCase()
if (!email) {
  console.error("Pass an email address.")
  process.exit(1)
}

const [row] = await db
  .select({ id: user.id, emailVerified: user.emailVerified, role: user.role })
  .from(user)
  .where(eq(sql`lower(${user.email})`, email))

if (!row) {
  console.log("no such user")
  process.exit(0)
}

const accounts = await db
  .select({ providerId: account.providerId, hasPassword: sql<boolean>`${account.password} is not null` })
  .from(account)
  .where(eq(account.userId, row.id))

console.log("emailVerified:", row.emailVerified, "| role:", row.role)
console.log("accounts:", accounts)
process.exit(0)
