import { drizzle } from "drizzle-orm/neon-serverless"
import { neonConfig } from "@neondatabase/serverless"
import { env } from "../config.js"
import * as schema from "./schema.js"

// A local Postgres speaks TCP and this driver speaks WebSocket, so development sends it
// through Neon's wsproxy. Never in production: there the driver reaches Neon directly,
// and both halves of this test must fail for that to stay true.
if (env.NODE_ENV !== "production" && env.DATABASE_WS_PROXY) {
  // Host, port and route, with no protocol: the driver appends `?address=host:port`.
  neonConfig.wsProxy = env.DATABASE_WS_PROXY
  // Defaults to true, and the local proxy serves plain ws.
  neonConfig.useSecureWebSocket = false
  // Defaults to "password", which pipelines the handshake only for cleartext password
  // auth. Postgres 17 negotiates scram-sha-256, so the pipelining has to be off.
  neonConfig.pipelineConnect = false
}

export const db = drizzle(env.DATABASE_URL, { schema })
