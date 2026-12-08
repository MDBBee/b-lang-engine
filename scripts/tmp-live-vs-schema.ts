/**
 * Read-only: full live-database vs schema.ts comparison, both directions.
 *
 * Run before any `db:push`, because push resolves differences by changing the database.
 * Anything the database has that the schema lacks is what push would DROP.
 */
import { sql } from "drizzle-orm"
import { getTableConfig, PgTable } from "drizzle-orm/pg-core"
import { db } from "../src/core/database/index.js"
import * as schema from "../src/core/database/schema.js"

const live = new Map<string, Set<string>>()
const rows = await db.execute(sql`
  select table_name, column_name from information_schema.columns
  where table_schema = 'public'
`)
for (const r of rows.rows as Array<{ table_name: string; column_name: string }>) {
  if (!live.has(r.table_name)) live.set(r.table_name, new Set())
  live.get(r.table_name)!.add(r.column_name)
}

let risky = 0
let newTables = 0

for (const value of Object.values(schema)) {
  if (!(value instanceof PgTable)) continue
  const config = getTableConfig(value)
  const liveCols = live.get(config.name)
  const schemaCols = config.columns.map((c) => c.name)

  if (!liveCols) {
    console.log(`WOULD CREATE  ${config.name}  (${schemaCols.length} columns)`)
    newTables += 1
    continue
  }
  const toAdd = schemaCols.filter((c) => !liveCols.has(c))
  const toDrop = [...liveCols].filter((c) => !schemaCols.includes(c))
  if (toAdd.length) console.log(`WOULD ADD COLUMN  ${config.name}: ${toAdd.join(", ")}`)
  if (toDrop.length) {
    console.log(`WOULD DROP COLUMN  ${config.name}: ${toDrop.join(", ")}   <-- DESTRUCTIVE`)
    risky += 1
  }
}

const schemaNames = new Set(
  Object.values(schema)
    .filter((v) => v instanceof PgTable)
    .map((v) => getTableConfig(v as PgTable).name),
)
for (const table of live.keys()) {
  if (!schemaNames.has(table) && !table.startsWith("__drizzle")) {
    console.log(`WOULD DROP TABLE  ${table}   <-- DESTRUCTIVE`)
    risky += 1
  }
}

console.log(
  risky === 0
    ? `\nSAFE: push would only create ${newTables} table(s) and drop nothing.\n`
    : `\nNOT SAFE: ${risky} destructive change(s) above. Do not push.\n`,
)
process.exit(0)
