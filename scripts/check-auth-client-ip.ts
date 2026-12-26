import { createRequire } from "node:module"
import { readFileSync } from "node:fs"
import path from "node:path"

const requireFromBetterAuth = createRequire(import.meta.resolve("better-auth"))
const ipModulePath = requireFromBetterAuth.resolve("@better-auth/core/utils/ip")
const { getIPFromHeader } = (await import(
  path.sep === "\\" ? `file:///${ipModulePath.replace(/\\/g, "/")}` : ipModulePath
)) as { getIPFromHeader: (value: string, options?: { trustedProxies?: string[] }) => string | null }

const corePackage = path.resolve(path.dirname(ipModulePath), "..", "..", "package.json")
const coreVersion = (JSON.parse(readFileSync(corePackage, "utf8")) as { version: string }).version

const PROXY_CIDRS = ["10.0.0.0/8", "172.16.0.0/12"]

const cases: [string, string][] = [
  ["single value (one proxy that replaces)", "203.0.113.7"],
  ["client spoof + real IP appended", "1.2.3.4, 203.0.113.7"],
  ["client, then two internal hops", "203.0.113.7, 172.16.3.9, 10.1.2.3"],
  ["pure spoof, no trusted hop at all", "1.2.3.4, 5.6.7.8"],
]

console.log(`@better-auth/core ${coreVersion}\n`)

for (const [label, header] of cases) {
  console.log(label)
  console.log(`  x-forwarded-for:     ${header}`)
  console.log(`  no trustedProxies:   ${String(getIPFromHeader(header, {}))}`)
  console.log(
    `  with trustedProxies: ${String(getIPFromHeader(header, { trustedProxies: PROXY_CIDRS }))}`,
  )
  console.log()
}

console.log("null  => no per-client bucket: every caller shares one limit for that path.")
console.log("Note the last case: with trustedProxies but no trusted hop, the rightmost")
console.log("untrusted value wins, and that one is still chosen by the caller. The list has")
console.log("to match the proxy that actually fronts the engine for it to mean anything.")
