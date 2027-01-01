import type { NextFunction, Request, Response } from "express"
import { ZodError } from "zod"
import { describeModelFailure, INTERNAL_MESSAGE, isModelFailure } from "../llm/failure.js"
import { StorageError } from "../storage/s3.js"

const MODEL_ERROR_CODES = new Set([
  "BREAKDOWN_FAILED",
  "REVIEW_FAILED",
  "TRANSCRIBE_FAILED",
  "TRANSLATION_FAILED",
  "TTS_PROVIDER_FAILED",
  "YKI_GRADING_INCOMPLETE",
  "YKI_MODEL_FAILED",
])

export function errorHandler() {
  return (err: Error, req: Request, res: Response, _next: NextFunction) => {
    if (res.headersSent) {
      res.end()
      return
    }

    if (err instanceof ZodError) {
      res.status(400).json({
        error: err.issues?.[0]?.message || "Validation failed",
        code: "VALIDATION_ERROR",
      })
      return
    }

    if (err instanceof StorageError) {
      console.error(`[${req.method} ${req.originalUrl}] ${err.code}:`, err)
      const missing = err.statusCode === 403 || err.statusCode === 404
      res.status(missing ? 404 : 502).json({
        error: missing
          ? "That file is no longer available."
          : "File storage is unavailable. Please try again.",
        code: missing ? "FILE_NOT_FOUND" : "STORAGE_UNAVAILABLE",
      })
      return
    }

    if (isModelFailure(err)) {
      const { status, code, message } = describeModelFailure("The selected AI model", err)
      console.error(`[${req.method} ${req.originalUrl}] ${code}:`, err)
      res.status(status).json({ error: message, code })
      return
    }

    const anyErr = err as Error & { status?: unknown; statusCode?: unknown; code?: string }
    const code = anyErr.code ?? "INTERNAL_ERROR"

    const ours = typeof anyErr.code === "string"
    const status = ours ? (httpStatus(anyErr.status) ?? httpStatus(anyErr.statusCode) ?? 500) : 500

    if (status >= 500) {
      console.error(`[${req.method} ${req.originalUrl}] ${code}:`, err)
      res
        .status(status)
        .json({ error: MODEL_ERROR_CODES.has(code) ? err.message : INTERNAL_MESSAGE, code })
      return
    }

    res.status(status).json({
      error: err.message || "Request failed",
      code,
    })
  }
}

function httpStatus(value: unknown): number | undefined {
  return typeof value === "number" && Number.isInteger(value) && value >= 400 && value <= 599
    ? value
    : undefined
}
