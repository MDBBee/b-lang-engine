import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js"
import { api } from "../http.js"
import { startOrResumeDeviceLogin } from "../device-login.js"
import { run } from "../results.js"
import { clearSession, session } from "../session.js"

export function registerAuthTools(server: McpServer): void {
  server.registerTool(
    "login",
    {
      title: "Sign in as an admin (optional)",
      description: [
        "Optional — the other tools start sign-in automatically when they need it, so you rarely call",
        "this. Use it only to authorize up front. Returns a URL and short code for an admin to open and",
        "Approve in their browser; never ask the user for a password.",
      ].join(" "),
    },
    run(async () => {
      if (session.token) return { status: "signed_in", signedInAs: session.signedInAs }
      const info = await startOrResumeDeviceLogin()
      return {
        status: "authorization_pending",
        url: info.url,
        code: info.code,
        expiresInMinutes: info.expiresInMinutes,
        instructions:
          "Open the URL as an admin, confirm the code matches, and press Approve, then continue.",
      }
    }),
  )

  server.registerTool(
    "logout",
    {
      title: "Sign out",
      description: "Revoke this server's admin session on the engine.",
    },
    run(async () => {
      if (!session.token) return { status: "signed_out" }
      await api("/api/auth/sign-out", { method: "POST", body: {} }).catch(() => undefined)
      clearSession()
      return { status: "signed_out" }
    }),
  )
}
