/** Read-only. Who exists and what role they hold, for the access check. */
import { db } from "../src/core/database/index.js"
import { user } from "../src/core/database/schema.js"

const rows = await db.select({ id: user.id, role: user.role, email: user.email }).from(user)
for (const row of rows) {
  console.log(`${row.role ?? "user"}\t${row.id.slice(0, 8)}…\t${row.email.replace(/(.{2}).*(@.*)/, "$1***$2")}`)
}
process.exit(0)
