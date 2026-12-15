import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { homedir } from "node:os"
import { ENGINE_URL } from "./config.js"

const SESSION_FILE = process.env.MCP_SESSION_FILE ?? join(homedir(), ".b-lang", "mcp-session.json")

export type PersistedSession = { token: string; signedInAs: string; engineUrl: string }

export const session: { token: string | null; signedInAs: string | null } = {
  token: null,
  signedInAs: null,
}

export function setSession(token: string, signedInAs: string): void {
  session.token = token
  session.signedInAs = signedInAs
  try {
    mkdirSync(dirname(SESSION_FILE), { recursive: true })
    writeFileSync(SESSION_FILE, JSON.stringify({ token, signedInAs, engineUrl: ENGINE_URL }), {
      mode: 0o600,
    })
  } catch (error) {
    console.error(`[mcp] could not persist session: ${(error as Error).message}`)
  }
}

export function clearSession(): void {
  session.token = null
  session.signedInAs = null
  try {
    rmSync(SESSION_FILE, { force: true })
  } catch {}
}

export function readPersistedSession(): PersistedSession | null {
  try {
    const parsed = JSON.parse(readFileSync(SESSION_FILE, "utf8")) as Partial<PersistedSession>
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
