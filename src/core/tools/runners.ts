/**
 * The in-app door's tool execution.
 *
 * Instead of duplicating a per-tool dispatch table here (which has to be updated every
 * time a new tool is added), this runner **reuses the registry's HTTP mapping** — exactly
 * what the MCP server does. For each tool call, we build the engine HTTP request via
 * `tool.request(args)`, send it over a loopback fetch, forwarding the user's session
 * cookie, and then run `tool.extract` on the response.
 *
 * Net effect: adding a new tool is one edit — register it in `registry.ts` and both the
 * MCP server and the in-app chatbot pick it up automatically. There is no more
 * hand-maintained runner map that can drift from the catalogue.
 *
 * This module may import no database or feature service — the request goes out through
 * the engine's own HTTP stack, which re-runs `requireAuth` / `requireAdmin` on each
 * route. That is the trust boundary, and it is the same one MCP crosses.
 */
import { z } from "zod"
import { env } from "../config.js"
import { findTool, toolAllowed } from "./registry.js"

export class ToolError extends Error {
  constructor(
    message: string,
    public code: string,
    public status = 400,
  ) {
    super(message)
    this.name = "ToolError"
  }
}

export type ToolContext = {
  userId: string
  role: string
  /** The caller's session cookie, forwarded verbatim so requireAuth sees the same user. */
  cookie: string
  /** Base URL for the engine's own HTTP API. Defaults to loopback on `env.PORT`. */
  engineUrl?: string
}

function baseUrl(ctx: ToolContext): string {
  return ctx.engineUrl ?? `http://127.0.0.1:${env.PORT}`
}

/**
 * Validate and run one tool as this user.
 *
 * The role check here mirrors the registry's own access ladder so an unauthorised call is
 * refused before any HTTP round trip. The route it dispatches to re-applies requireAdmin
 * if applicable — the catalogue and the route guards are the same trust boundary from
 * two directions.
 */
export async function executeTool(
  name: string,
  rawArgs: Record<string, unknown>,
  ctx: ToolContext,
): Promise<unknown> {
  const tool = findTool(name)
  if (!tool) throw new ToolError(`Unknown tool: ${name}`, "UNKNOWN_TOOL", 404)
  if (!toolAllowed(tool.access, ctx.role)) {
    throw new ToolError(`${name} is available to admins only.`, "FORBIDDEN", 403)
  }

  const args = tool.inputSchema ? z.object(tool.inputSchema).parse(rawArgs) : {}
  const request = tool.request(args as Record<string, unknown>)

  const response = await fetch(new URL(request.path, baseUrl(ctx)), {
    method: request.method,
    headers: {
      ...(ctx.cookie ? { cookie: ctx.cookie } : {}),
      ...(request.body === undefined ? {} : { "content-type": "application/json" }),
    },
    body: request.body === undefined ? undefined : JSON.stringify(request.body),
  })

  if (response.status === 204) {
    return tool.extract ? tool.extract(null, args as Record<string, unknown>) : null
  }

  const payload = (await response.json().catch(() => null)) as
    { error?: string; code?: string } | Record<string, unknown> | null

  if (!response.ok) {
    const message =
      (payload &&
      typeof payload === "object" &&
      "error" in payload &&
      typeof payload.error === "string"
        ? payload.error
        : null) ?? `The engine answered ${response.status}.`
    const code =
      (payload &&
      typeof payload === "object" &&
      "code" in payload &&
      typeof payload.code === "string"
        ? payload.code
        : null) ?? "TOOL_ERROR"
    throw new ToolError(message, code, response.status)
  }

  return tool.extract ? tool.extract(payload, args as Record<string, unknown>) : payload
}
