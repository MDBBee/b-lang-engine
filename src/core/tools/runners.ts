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
  cookie: string
  engineUrl?: string
}

function baseUrl(ctx: ToolContext): string {
  return ctx.engineUrl ?? `http://127.0.0.1:${env.PORT}`
}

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
