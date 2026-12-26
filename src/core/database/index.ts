import { drizzle } from "drizzle-orm/neon-serverless"
import { neonConfig } from "@neondatabase/serverless"
import { env } from "../config.js"
import * as schema from "./schema.js"

if (env.NODE_ENV !== "production" && env.DATABASE_WS_PROXY) {
  neonConfig.wsProxy = env.DATABASE_WS_PROXY
  neonConfig.useSecureWebSocket = false
  neonConfig.pipelineConnect = false
}

export const db = drizzle(env.DATABASE_URL, { schema })

db.$client.on("error", (error: Error) => {
  console.error("[database] connection error outside a query:", error.message)
})
