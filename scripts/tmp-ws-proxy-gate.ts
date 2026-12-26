import { neonConfig } from "@neondatabase/serverless"

await import("../src/core/database/index.js")

console.log(
  JSON.stringify({
    NODE_ENV: process.env.NODE_ENV ?? "(unset)",
    DATABASE_WS_PROXY: process.env.DATABASE_WS_PROXY ?? "(unset)",
    wsProxy: neonConfig.wsProxy ?? "(default)",
    useSecureWebSocket: neonConfig.useSecureWebSocket,
    pipelineConnect: neonConfig.pipelineConnect,
  }),
)
