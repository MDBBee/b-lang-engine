/**
 * Throwaway: prove the confirmed-tool route is mounted and guarded.
 *
 * Imports the app (never server.ts) and binds an ephemeral port, so it needs no running
 * dev server. A mounted route answers 401 signed out; an unmounted one answers 404 —
 * that contrast is the whole check, so a bogus path is probed alongside it.
 * Run: pnpm exec tsx scripts/tmp-verify-tool-route.ts
 */
import { createApp } from "../src/app.js"

const app = createApp()
const server = app.listen(0)
await new Promise((resolve) => server.once("listening", resolve))
const address = server.address()
if (!address || typeof address === "string") throw new Error("no port")
const base = `http://127.0.0.1:${address.port}`

async function probe(method: string, path: string, body?: unknown) {
  const response = await fetch(`${base}${path}`, {
    method,
    headers: body ? { "content-type": "application/json" } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  })
  const text = await response.text()
  return { status: response.status, body: text.slice(0, 120) }
}

const base_path = "/api/chatbot/conversations"
const cases: [string, string, unknown?][] = [
  ["POST", `${base_path}/tools/execute`, { name: "list_sections" }],
  ["POST", `${base_path}/tools/execute`, { name: "delete_question", arguments: { questionId: "x" } }],
  ["POST", `${base_path}/message`, { content: "hi", history: [] }],
  ["POST", `${base_path}/definitely-not-a-route`, {}],
  // The on-demand English help for a bank question.
  ["POST", "/api/taxi-exam/bank/questions/abc/help", {}],
  ["POST", "/api/taxi-exam/bank/questions/abc/not-a-route", {}],
  // The duplicate-audit endpoint.
  ["GET", "/api/taxi-exam/bank/duplicates"],
  ["GET", "/api/taxi-exam/bank/duplicates-not-a-route"],
]

let failures = 0
for (const [method, path, body] of cases) {
  const result = await probe(method, path, body)
  const expected = path.includes("not-a-route") ? 404 : 401
  const ok = result.status === expected
  if (!ok) failures += 1
  console.log(
    `${ok ? "ok  " : "FAIL"} ${method} ${path.padEnd(42)} -> ${result.status} (expected ${expected}) ${result.body}`,
  )
}

server.close()
console.log(
  failures === 0
    ? "\nPASS: /tools/execute is mounted and refuses an unauthenticated caller"
    : `\n${failures} FAILURE(S)`,
)
process.exit(failures === 0 ? 0 : 1)
