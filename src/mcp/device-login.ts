import { spawn } from "node:child_process"
import { CLIENT_ID, ENGINE_URL } from "./config.js"
import { ToolError } from "./results.js"
import { clearSession, readPersistedSession, session, setSession } from "./session.js"

type PendingLogin = { userCode: string; url: string; expiresAt: number }

async function whoami(token: string): Promise<string | null> {
  const response = await fetch(new URL("/api/auth/get-session", ENGINE_URL), {
    headers: { authorization: `Bearer ${token}` },
  }).catch(() => null)
  if (!response?.ok) return null
  const payload = (await response.json().catch(() => null)) as { user?: { email?: string } } | null
  return payload?.user ? (payload.user.email ?? "an admin") : null
}

let pending: PendingLogin | null = null
let lastLoginError: string | null = null

function openInBrowser(url: string): void {
  if (process.env.MCP_OPEN_BROWSER === "false") return
  try {
    const command =
      process.platform === "win32" ? "cmd" : process.platform === "darwin" ? "open" : "xdg-open"
    const args = process.platform === "win32" ? ["/c", "start", "", url] : [url]
    spawn(command, args, { detached: true, stdio: "ignore" }).unref()
  } catch {}
}

export type LoginPrompt = {
  url: string
  code: string
  expiresInMinutes: number
  resumed: boolean
}

export async function startOrResumeDeviceLogin(): Promise<LoginPrompt> {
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
  openInBrowser(pending.url)
  return {
    url: pending.url,
    code: pending.userCode,
    expiresInMinutes: Math.round((payload.expires_in ?? 600) / 60),
    resumed: false,
  }
}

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
      pending = null
      lastLoginError = null
      const signedInAs = (await whoami(payload.access_token)) ?? "an admin"
      setSession(payload.access_token, signedInAs)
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

export async function requireSession(): Promise<string> {
  if (session.token) return session.token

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

export async function restoreSession(): Promise<void> {
  const persisted = readPersistedSession()
  if (!persisted || persisted.engineUrl !== ENGINE_URL) return

  const signedInAs = await whoami(persisted.token)
  if (signedInAs) {
    setSession(persisted.token, signedInAs)
    console.error(`[mcp] restored session for ${signedInAs}`)
  } else {
    clearSession()
    console.error("[mcp] stored session was rejected; a fresh sign-in will be requested")
  }
}
