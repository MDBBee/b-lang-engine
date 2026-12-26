import { sql } from "drizzle-orm"
import { db } from "../src/core/database/index.js"

try {
  const result = await db.execute(
    sql`select current_database() as db, current_setting('server_version') as version,
               (select count(*) from "user") as users,
               (select count(*) from lectures) as lectures`,
  )
  console.log("OK", JSON.stringify(result.rows[0]))
  process.exit(0)
} catch (error) {
  const seen: string[] = []
  let node: unknown = error
  for (let depth = 0; node && depth < 6; depth += 1) {
    const e = node as Record<string, unknown>
    for (const key of ["message", "code", "severity", "detail", "routine"] as const) {
      const value = e[key]
      if (typeof value === "string" && !seen.includes(value)) seen.push(`${key}: ${value}`)
    }
    node = e.cause ?? e.error ?? (typeof e.message === "object" ? e.message : null)
  }
  console.log("FAILED\n" + seen.join("\n"))
  process.exit(1)
}
