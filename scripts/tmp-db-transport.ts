/**
 * Throwaway: which Neon transport works.
 *
 * The app uses the **WebSocket** pool driver (`drizzle-orm/neon-serverless`). This runs the
 * same credentials over Neon's HTTP SQL endpoint as well, so a credential fault (a real
 * Postgres error) is separated from a WebSocket transport fault (an opaque `ErrorEvent`).
 * Nothing secret is printed. `npx tsx scripts/tmp-db-transport.ts`
 */
import { neon, neonConfig, Pool } from "@neondatabase/serverless"
import { env } from "../src/core/config.js"

console.log("node:", process.version)
console.log("global WebSocket present:", typeof globalThis.WebSocket !== "undefined")
console.log("neonConfig.webSocketConstructor set:", Boolean(neonConfig.webSocketConstructor))

// 1. HTTP SQL endpoint: no WebSocket involved.
try {
  const sql = neon(env.DATABASE_URL)
  const rows = await sql`select 1 as ok`
  console.log("http sql:", JSON.stringify(rows))
} catch (error) {
  const err = error as Error & { code?: string; sourceError?: Error }
  console.log("http sql: FAILED", err.name, "|", err.message, "| code:", err.code)
}

// 2. WebSocket pool: exactly what the app uses.
try {
  const pool = new Pool({ connectionString: env.DATABASE_URL })
  const result = await pool.query("select 1 as ok")
  console.log("ws pool:", JSON.stringify(result.rows))
  await pool.end()
} catch (error) {
  const err = error as Error & { code?: string }
  console.log("ws pool: FAILED", err.name, "|", err.message || "(empty message)", "| code:", err.code)
}

process.exit(0)
