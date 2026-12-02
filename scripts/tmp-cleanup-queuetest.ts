/** Removes only the `queue-test*` lectures my throwaway scripts created. */
import { like, inArray } from "drizzle-orm"
import { db } from "../src/core/database/index.js"
import { lectures } from "../src/core/database/schema.js"

const stale = await db
  .select({ id: lectures.id, name: lectures.name })
  .from(lectures)
  .where(like(lectures.name, "queue-test%"))

console.log(`removing ${stale.length}:`)
for (const row of stale) console.log(`  "${row.name}"`)
if (stale.length) await db.delete(lectures).where(inArray(lectures.id, stale.map((r) => r.id)))
console.log("done")
process.exit(0)
