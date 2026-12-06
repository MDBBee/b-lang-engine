/**
 * Throwaway: why the database is unreachable, without printing anything secret.
 *
 * Reports DNS, TCP:443 and a plain HTTPS GET against the database host, plus a control
 * host, so a Neon-side fault is separated from a network-wide one. The host itself is
 * never printed. `npx tsx scripts/tmp-db-reachability.ts`
 */
import { lookup } from "node:dns/promises"
import { connect } from "node:net"
import { env } from "../src/core/config.js"

const host = new URL(env.DATABASE_URL.replace(/^postgres(ql)?:/, "https:")).hostname

async function tcp(target: string, port: number, timeoutMs = 8000): Promise<string> {
  return new Promise((resolve) => {
    const socket = connect({ host: target, port, timeout: timeoutMs })
    socket.on("connect", () => {
      socket.destroy()
      resolve("ok")
    })
    socket.on("timeout", () => {
      socket.destroy()
      resolve("timeout")
    })
    socket.on("error", (error: NodeJS.ErrnoException) => resolve(error.code ?? error.message))
  })
}

console.log("db host length:", host.length, "| suffix:", host.slice(-20))

try {
  const resolved = await lookup(host)
  console.log("db dns:", "ok", "| family:", resolved.family)
} catch (error) {
  console.log("db dns: FAILED", (error as NodeJS.ErrnoException).code)
}

console.log("db tcp:443:", await tcp(host, 443))
console.log("db tcp:5432:", await tcp(host, 5432))
console.log("control tcp openrouter.ai:443:", await tcp("openrouter.ai", 443))

try {
  const response = await fetch(`https://${host}/`, {
    signal: AbortSignal.timeout(8000),
  })
  console.log("db https GET:", response.status)
} catch (error) {
  console.log("db https GET: FAILED", (error as Error).name, (error as Error).message)
}

process.exit(0)
