import type { NextFunction, Request, Response } from "express"
import { allowedOrigins } from "../config.js"

const MUTATING = new Set(["POST", "PUT", "PATCH", "DELETE"])

export function securityHeaders() {
  return (_req: Request, res: Response, next: NextFunction) => {
    res.setHeader("X-Frame-Options", "DENY")
    res.setHeader("Content-Security-Policy", "frame-ancestors 'none'")
    res.setHeader("X-Content-Type-Options", "nosniff")
    res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin")
    res.setHeader("Permissions-Policy", "camera=(), microphone=(), geolocation=()")
    next()
  }
}

function originOf(value: string): string | null {
  try {
    return new URL(value).origin
  } catch {
    return null
  }
}

export function blockCrossSiteWrites() {
  const allowed = new Set(allowedOrigins.map((o) => originOf(o) ?? o))

  return (req: Request, res: Response, next: NextFunction) => {
    if (!MUTATING.has(req.method)) return next()
    if (req.path.startsWith("/api/auth/")) return next()

    const auth = req.headers.authorization
    if (auth && auth.toLowerCase().startsWith("bearer ")) return next()

    const origin = req.headers.origin
    const referer = req.headers.referer

    if (!origin && !referer) return next()

    const candidate = origin ?? (referer ? originOf(referer) : null)
    if (candidate && allowed.has(candidate)) return next()

    res.status(403).json({
      error: "Cross-site request refused.",
      code: "CROSS_SITE_BLOCKED",
    })
  }
}
