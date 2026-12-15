import { ENGINE_URL } from "./config.js"
import { requireSession } from "./device-login.js"
import { ToolError } from "./results.js"
import { clearSession } from "./session.js"

export type EngineInit = { method?: string; body?: unknown }

export async function engineFetch<T>(
  path: string,
  token: string,
  init: EngineInit = {},
): Promise<T> {
  const response = await fetch(new URL(path, ENGINE_URL), {
    method: init.method ?? "GET",
    headers: {
      authorization: `Bearer ${token}`,
      ...(init.body === undefined ? {} : { "content-type": "application/json" }),
    },
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  })

  if (response.status === 401) {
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

export async function api<T>(path: string, init: EngineInit = {}): Promise<T> {
  const token = await requireSession()
  try {
    return await engineFetch<T>(path, token, init)
  } catch (error) {
    if (error instanceof ToolError && error.code === "NOT_SIGNED_IN") clearSession()
    throw error
  }
}
