/**
 * What `db:migrate` would be applying, read through the app's own driver.
 *
 * `db:migrate` applies every pending file, not just the newest, so this prints the
 * ledger's count and whether `test_sessions.skills` exists before anything is run.
 * Imports core/database so the wsproxy gate and the Neon driver are the real ones
 * (see DATA_TRANSFER.md), rather than a hand-built client that proves nothing.
 */
import { sql } from "drizzle-orm"
import { db } from "../src/core/database/index.js"

const ledger = await db.execute(
  sql`select count(*)::int as applied from drizzle.__drizzle_migrations`,
)
const column = await db.execute(
  sql`select data_type from information_schema.columns
      where table_name = 'test_sessions' and column_name = 'skills'`,
)

console.log("migrations applied:", ledger.rows[0]?.applied)
console.log("test_sessions.skills:", column.rows[0]?.data_type ?? "absent")
process.exit(0)
