import { randomUUID } from "node:crypto"
import { appendFileSync, mkdirSync } from "node:fs"
import { dirname, resolve } from "node:path"
import type { NextFunction, Request, Response } from "express"
import { env } from "./config.js"

const sensitiveKey = /password|authorization|cookie|secret|token|otp|code|api.?key/i
const maxLoggedStringLength = 4_000
const logFilePath = resolve(process.cwd(), "logs/engine.log")

/** Writes a log line to the console and to logs/engine.log so logs survive terminal clears. */
export function logLine(line: string) {
  console.info(line)
  try {
    mkdirSync(dirname(logFilePath), { recursive: true })
    appendFileSync(logFilePath, `${line}\n`, "utf8")
  } catch {
    // Logging must never break the request path.
  }
}

export function sanitizeLogValue(value: unknown, key = "", depth = 0): unknown {
  if (sensitiveKey.test(key)) return "[REDACTED]"
  if (typeof value === "string") {
    if (value.startsWith("data:")) return "[DATA URL REDACTED]"
    return value.length > maxLoggedStringLength
      ? `${value.slice(0, maxLoggedStringLength)}… [truncated ${value.length - maxLoggedStringLength} chars]`
      : value
  }
  if (typeof value !== "object" || value === null) return value
  if (Buffer.isBuffer(value) || ArrayBuffer.isView(value)) return "[BINARY DATA REDACTED]"
  if (depth >= 6) return "[MAX LOG DEPTH]"
  if (Array.isArray(value)) {
    const items = value.slice(0, 20).map((item) => sanitizeLogValue(item, "", depth + 1))
    if (value.length > items.length) items.push(`[${value.length - items.length} more items]`)
    return items
  }

  return Object.fromEntries(
    Object.entries(value)
      .slice(0, 100)
      .map(([entryKey, entryValue]) => [
        entryKey,
        sanitizeLogValue(entryValue, entryKey, depth + 1),
      ]),
  )
}

export function logDevelopmentEvent(event: string, details: Record<string, unknown>) {
  if (env.NODE_ENV !== "development") return
  const safeDetails = sanitizeLogValue(details) as Record<string, unknown>
  logLine(JSON.stringify({ event, timestamp: new Date().toISOString(), ...safeDetails }, null, 2))
}

export function logLLMResponse(response: {
  operation: string
  model: string
  responseId?: string | null
  finishReason?: string | null
  usage?: unknown
  content: string | null
  [key: string]: unknown
}) {
  if (env.NODE_ENV !== "development") return
  logLine(
    JSON.stringify(
      {
        event: "llm.response",
        timestamp: new Date().toISOString(),
        ...response,
      },
      null,
      2,
    ),
  )
}

export function requestLogger(req: Request, res: Response, next: NextFunction) {
  if (env.NODE_ENV !== "development") {
    next()
    return
  }

  const requestId = randomUUID()
  const startedAt = Date.now()
  const requestDetails = {
    requestId,
    clientRequestId: req.get("x-client-request-id") ?? null,
    method: req.method,
    path: req.path,
    query: sanitizeLogValue(req.query),
    contentType: req.get("content-type") ?? null,
    ip: req.ip,
    remoteAddress: req.socket.remoteAddress ?? null,
  }

  res.setHeader("x-request-id", requestId)
  logLine(
    JSON.stringify({
      event: "http.request",
      timestamp: new Date(startedAt).toISOString(),
      ...requestDetails,
    }),
  )
  res.on("finish", () => {
    // req.path is rewritten by route mounting, so match on the original URL.
    const originalPath = req.originalUrl.split("?")[0]
    const authRequest = originalPath.startsWith("/api/auth/")
    const taxiExamRequest = originalPath.startsWith("/api/taxi-exam/")
    logLine(
      JSON.stringify({
        event: "http.response",
        timestamp: new Date().toISOString(),
        ...requestDetails,
        statusCode: res.statusCode,
        durationMs: Date.now() - startedAt,
        body:
          authRequest || taxiExamRequest ? "[BODY OMITTED]" : sanitizeLogValue(req.body ?? null),
      }),
    )
  })

  next()
}
