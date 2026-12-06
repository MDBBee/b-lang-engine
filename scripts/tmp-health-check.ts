/** Boots the Express app alone (never server.ts, which would run job recovery). */
import { createApp } from "../src/app.js"

const server = createApp().listen(3099)
for (const path of ["/health", "/api/health"]) {
  const res = await fetch(`http://127.0.0.1:3099${path}`)
  console.log(path, res.status, res.headers.get("cache-control"), await res.text())
}
server.close()
