/** Read-only. Which users exist, and how many job rows each actually has. */
import { desc, eq, sql } from "drizzle-orm"
import { db } from "../src/core/database/index.js"
import { jobs, user } from "../src/core/database/schema.js"

const people = await db
  .select({ id: user.id, name: user.name, email: user.email, role: user.role })
  .from(user)

console.log(`\nusers (${people.length}):`)
for (const person of people) {
  const [count] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(jobs)
    .where(eq(jobs.userId, person.id))
  console.log(
    `  ${(person.role ?? "user").padEnd(5)} ${String(count?.n ?? 0).padStart(3)} jobs  ${person.name} <${person.email}>`,
  )
}

const rows = await db
  .select({ type: jobs.type, status: jobs.status, label: jobs.label, userId: jobs.userId, createdAt: jobs.createdAt })
  .from(jobs)
  .orderBy(desc(jobs.createdAt))
  .limit(30)

console.log(`\njob rows, newest first (${rows.length}):`)
for (const row of rows) {
  const owner = people.find((person) => person.id === row.userId)
  console.log(
    `  ${row.createdAt.toISOString().slice(0, 16)}  ${row.type.padEnd(16)} ${row.status.padEnd(9)} ${owner?.email ?? row.userId}`,
  )
}

const byType = await db
  .select({ type: jobs.type, n: sql<number>`count(*)::int` })
  .from(jobs)
  .groupBy(jobs.type)
console.log(`\nby type: ${byType.map((row) => `${row.type}=${row.n}`).join(", ") || "none"}`)

process.exit(0)
