/**
 * stdio MCP server over the shared taxi-exam question bank.
 *
 * It holds no database credentials. Every tool is an HTTP call to the engine,
 * which runs `requireAuth` + `requireAdmin` exactly as it does for the browser,
 * so the server can do nothing an admin could not do in the app.
 *
 * Identity comes from a device login: the `login` tool asks the engine for a
 * short code, an admin approves it at /app/device in their browser, and the
 * engine hands back a session token. The token lives only in this process's
 * memory, so it ends with the session, and `logout` revokes it on the engine.
 *
 * Loaded by `server.ts`, which redirects console output to stderr first.
 */
import { spawn } from "node:child_process"
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { homedir } from "node:os"
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js"
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js"
import { TAXI_BANK_TOOLS } from "../core/tools/registry.js"

/**
 * Where the signed-in session survives restarts, so editing this file or
 * Ctrl+C'ing `mcp:dev` doesn't force the admin to re-approve.
 * Override with MCP_SESSION_FILE to use a different path (CI, read-only FS).
 */
const SESSION_FILE = process.env.MCP_SESSION_FILE ?? join(homedir(), ".b-lang", "mcp-session.json")

type PersistedSession = { token: string; signedInAs: string; engineUrl: string }

function readPersistedSession(): PersistedSession | null {
  try {
    const raw = readFileSync(SESSION_FILE, "utf8")
    const parsed = JSON.parse(raw) as Partial<PersistedSession>
    if (!parsed.token || !parsed.engineUrl) return null
    return {
      token: parsed.token,
      signedInAs: parsed.signedInAs ?? "an admin",
      engineUrl: parsed.engineUrl,
    }
  } catch {
    return null
  }
}

function writePersistedSession(session: PersistedSession) {
  try {
    mkdirSync(dirname(SESSION_FILE), { recursive: true })
    writeFileSync(SESSION_FILE, JSON.stringify(session), { mode: 0o600 })
  } catch (error) {
    console.error(`[mcp] could not persist session: ${(error as Error).message}`)
  }
}

function clearPersistedSession() {
  try {
    rmSync(SESSION_FILE, { force: true })
  } catch {
    // ignore
  }
}

/**
 * Open a URL in the host user's default browser, cross-platform.
 * Set MCP_OPEN_BROWSER=false to suppress (useful on headless hosts / CI).
 * Any failure is swallowed — the text instructions in the error message
 * remain the reliable fallback.
 */
function openInBrowser(url: string): void {
  if (process.env.MCP_OPEN_BROWSER === "false") return
  try {
    const command =
      process.platform === "win32" ? "cmd" : process.platform === "darwin" ? "open" : "xdg-open"
    const args = process.platform === "win32" ? ["/c", "start", "", url] : [url]
    spawn(command, args, { detached: true, stdio: "ignore" }).unref()
  } catch {
    // ignore — stderr from here would corrupt stdout under some SDK versions
  }
}

const ENGINE_URL = process.env.B_LANG_ENGINE_URL ?? "http://localhost:3001"
/** Must match MCP_CLIENT_ID in core/auth/auth.ts; the engine refuses any other. */
const CLIENT_ID = "b-lang-mcp"

type PendingLogin = { userCode: string; url: string; expiresAt: number }

let token: string | null = null
let signedInAs: string | null = null
let pending: PendingLogin | null = null
let lastLoginError: string | null = null

/** A tool failure the agent can read and act on. */
class ToolError extends Error {
  constructor(
    message: string,
    public code: string,
  ) {
    super(message)
  }
}

function asJson(result: unknown) {
  return { content: [{ type: "text" as const, text: JSON.stringify(result, null, 2) }] }
}

function asError(error: unknown) {
  const code = error instanceof ToolError ? error.code : "INTERNAL_ERROR"
  const message = error instanceof Error ? error.message : String(error)
  return {
    isError: true,
    content: [{ type: "text" as const, text: JSON.stringify({ error: message, code }, null, 2) }],
  }
}

/** Ask the engine for a fresh device code, or resume the one in progress. */
async function startOrResumeDeviceLogin(): Promise<{
  url: string
  code: string
  expiresInMinutes: number
  resumed: boolean
}> {
  if (pending && pending.expiresAt > Date.now()) {
    return {
      url: pending.url,
      code: pending.userCode,
      expiresInMinutes: Math.max(1, Math.ceil((pending.expiresAt - Date.now()) / 60000)),
      resumed: true,
    }
  }

  const response = await fetch(new URL("/api/auth/device/code", ENGINE_URL), {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ client_id: CLIENT_ID }),
  })
  const payload = (await response.json().catch(() => null)) as {
    device_code?: string
    user_code?: string
    verification_uri_complete?: string
    expires_in?: number
    interval?: number
    error_description?: string
  } | null
  if (
    !response.ok ||
    !payload?.device_code ||
    !payload.user_code ||
    !payload.verification_uri_complete
  ) {
    throw new ToolError(
      payload?.error_description ?? `Could not start sign-in (${response.status}).`,
      "LOGIN_FAILED",
    )
  }

  const expiresAt = Date.now() + (payload.expires_in ?? 600) * 1000
  pending = { userCode: payload.user_code, url: payload.verification_uri_complete, expiresAt }
  lastLoginError = null
  void pollForToken(payload.device_code, payload.interval ?? 5, expiresAt)
  // Convenience: pop the Approve page open so admins don't have to copy-paste.
  // The text instructions still ship in the error message as the fallback.
  openInBrowser(pending.url)
  return {
    url: pending.url,
    code: pending.userCode,
    expiresInMinutes: Math.round((payload.expires_in ?? 600) / 60),
    resumed: false,
  }
}

/**
 * Return the session token. When there is none, start (or resume) a device
 * login and throw an error telling the agent what to show the user — so auth is
 * automatic: no tool ever has to call `login` first. The user approves once in
 * the browser and the retried call finds the token the background poll stored.
 */
async function requireSession(): Promise<string> {
  if (token) return token

  const priorError = lastLoginError
  const info = await startOrResumeDeviceLogin()
  const lead = info.resumed
    ? "Still waiting for an admin to approve this sign-in."
    : priorError
      ? `The previous sign-in did not finish (${priorError}). Started a new one.`
      : "This needs an admin to authorize the agent first."
  throw new ToolError(
    `${lead} Show the user this link and code, and ask them to open it, sign in as an admin, confirm the code matches, and press Approve — then run this again: ${info.url} (code ${info.code}).`,
    "AUTHORIZATION_REQUIRED",
  )
}

/** Call the engine as the signed-in admin, starting sign-in if there is none. */
async function api<T>(path: string, init: { method?: string; body?: unknown } = {}): Promise<T> {
  const bearer = await requireSession()

  const response = await fetch(new URL(path, ENGINE_URL), {
    method: init.method ?? "GET",
    headers: {
      authorization: `Bearer ${bearer}`,
      ...(init.body === undefined ? {} : { "content-type": "application/json" }),
    },
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  })

  if (response.status === 401) {
    token = null
    signedInAs = null
    clearPersistedSession()
    throw new ToolError(
      "The session expired or was revoked. Call the login tool again.",
      "NOT_SIGNED_IN",
    )
  }
  if (response.status === 204) return null as T

  const payload = (await response.json().catch(() => null)) as {
    error?: string
    code?: string
  } | null
  if (!response.ok) {
    throw new ToolError(
      payload?.error ?? `The engine answered ${response.status}.`,
      payload?.code ?? "ENGINE_ERROR",
    )
  }
  return payload as T
}

/** Poll the token endpoint until the admin approves, denies, or the code expires. */
async function pollForToken(deviceCode: string, intervalSeconds: number, expiresAt: number) {
  let interval = intervalSeconds
  while (Date.now() < expiresAt) {
    await new Promise((resolve) => setTimeout(resolve, interval * 1000))

    const response = await fetch(new URL("/api/auth/device/token", ENGINE_URL), {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        grant_type: "urn:ietf:params:oauth:grant-type:device_code",
        device_code: deviceCode,
        client_id: CLIENT_ID,
      }),
    })
    const payload = (await response.json().catch(() => null)) as {
      access_token?: string
      error?: string
      error_description?: string
    } | null

    if (payload?.access_token) {
      token = payload.access_token
      pending = null
      lastLoginError = null
      const session = await api<{ user?: { email?: string } } | null>(
        "/api/auth/get-session",
      ).catch(() => null)
      signedInAs = session?.user?.email ?? "an admin"
      writePersistedSession({ token, signedInAs, engineUrl: ENGINE_URL })
      console.error(`[mcp] signed in as ${signedInAs}`)
      return
    }
    if (payload?.error === "authorization_pending") continue
    if (payload?.error === "slow_down") {
      interval += 5
      continue
    }

    pending = null
    lastLoginError =
      payload?.error_description ?? payload?.error ?? `token endpoint answered ${response.status}`
    console.error(`[mcp] login ended: ${lastLoginError}`)
    return
  }

  pending = null
  lastLoginError = "the code expired before it was approved"
}

const server = new McpServer({ name: "b-lang-taxi-bank", version: "2.0.0" })

/** Wrap a tool body so every failure comes back as a readable error result. */
function run<A>(body: (args: A) => Promise<unknown>) {
  return async (args: A) => {
    try {
      return asJson(await body(args))
    } catch (error) {
      return asError(error)
    }
  }
}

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
    if (token) return { status: "signed_in", signedInAs }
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
    if (!token) return { status: "signed_out" }
    await api("/api/auth/sign-out", { method: "POST", body: {} }).catch(() => undefined)
    token = null
    signedInAs = null
    clearPersistedSession()
    return { status: "signed_out" }
  }),
)

// The 8 bank tools come from the shared registry, so this server and the in-app
// chatbot expose the same catalogue — only execution differs. Here each is an HTTP
// call to the engine as the signed-in admin; the engine's own requireAuth/requireAdmin
// on each route enforces the access level.
for (const tool of TAXI_BANK_TOOLS) {
  server.registerTool(
    tool.name,
    {
      title: tool.title,
      description: tool.description,
      ...(tool.inputSchema ? { inputSchema: tool.inputSchema } : {}),
    },
    run(async (args: Record<string, unknown>) => {
      const request = tool.request(args ?? {})
      const payload = await api<unknown>(request.path, {
        method: request.method,
        body: request.body,
      })
      return tool.extract ? tool.extract(payload, args ?? {}) : payload
    }),
  )
}

// Restore a signed-in session from a prior run so edits and restarts don't
// force the admin to re-approve. The token is only trusted if the engine's
// get-session agrees it is still valid; otherwise the stale file is cleared.
const persisted = readPersistedSession()
if (persisted && persisted.engineUrl === ENGINE_URL) {
  token = persisted.token
  signedInAs = persisted.signedInAs
  const alive = await api<{ user?: { email?: string } } | null>("/api/auth/get-session").catch(
    () => null,
  )
  if (alive?.user) {
    signedInAs = alive.user.email ?? signedInAs
    console.error(`[mcp] restored session for ${signedInAs}`)
  } else {
    token = null
    signedInAs = null
    clearPersistedSession()
    console.error("[mcp] stored session was rejected; a fresh sign-in will be requested")
  }
}

await server.connect(new StdioServerTransport())
console.error(
  `[mcp] b-lang-taxi-bank ready (engine ${ENGINE_URL}); admin approval is requested automatically on first use`,
)
