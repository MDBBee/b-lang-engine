import type { NextFunction, Response } from "express"
import { env } from "../config.js"
import { runtimeFlags } from "../runtime-flags.js"
import type { AuthRequest } from "../auth/middleware.js"

const WINDOW_MS = 60_000

type Window = { count: number; resetAt: number }

const windows = new Map<string, Window>()

function evictExpired(now: number): void {
  for (const [key, window] of windows) {
    if (window.resetAt <= now) windows.delete(key)
  }
}

let lastEvict = 0

export function consume(
  key: string,
  limit: number,
  now: number = Date.now(),
): { allowed: boolean; remaining: number; resetAt: number } {
  if (now - lastEvict > WINDOW_MS) {
    evictExpired(now)
    lastEvict = now
  }

  const existing = windows.get(key)
  if (!existing || existing.resetAt <= now) {
    const fresh = { count: 1, resetAt: now + WINDOW_MS }
    windows.set(key, fresh)
    return { allowed: true, remaining: limit - 1, resetAt: fresh.resetAt }
  }

  existing.count += 1
  const allowed = existing.count <= limit
  return {
    allowed,
    remaining: Math.max(0, limit - existing.count),
    resetAt: existing.resetAt,
  }
}

export function resetRateLimits(): void {
  windows.clear()
  lastEvict = 0
}

export function rateLimitModelCalls() {
  return async (req: AuthRequest, res: Response, next: NextFunction) => {
    const { rateLimitEnabled } = await runtimeFlags()
    if (!rateLimitEnabled) return next()

    const userId = req.user?.id
    if (!userId || req.user?.role === "admin") return next()

    const limit = env.RATE_LIMIT_PER_MINUTE
    const { allowed, remaining, resetAt } = consume(userId, limit)

    res.setHeader("RateLimit-Limit", String(limit))
    res.setHeader("RateLimit-Remaining", String(remaining))
    res.setHeader("RateLimit-Reset", String(Math.ceil((resetAt - Date.now()) / 1000)))

    if (!allowed) {
      const retryAfter = Math.ceil((resetAt - Date.now()) / 1000)
      res.setHeader("Retry-After", String(Math.max(1, retryAfter)))
      res.status(429).json({
        error: `Too many requests. You may make ${limit} AI requests a minute — try again in ${Math.max(1, retryAfter)}s.`,
        code: "RATE_LIMITED",
      })
      return
    }

    next()
  }
}
