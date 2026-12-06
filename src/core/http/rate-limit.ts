/**
 * A per-user ceiling on the routes that cost money.
 *
 * Better Auth's own rate limiting covers `/api/auth/*` and nothing else, so every
 * model-backed endpoint was open to an authenticated user in a loop: OpenRouter bills per
 * token, and `/api/tts` additionally occupies the `voice` lane, so a loop there slows the
 * app for everybody as well as costing money.
 *
 * **Keyed on the user id, not the IP.** Every route behind this is authenticated, and a
 * user id is the one identifier the caller cannot rotate — `x-forwarded-for` can be
 * invented freely unless a trusted proxy is configured.
 *
 * **In-process, like the job queue, and for the same reason.** A fixed-window counter in a
 * Map costs nothing while idle and needs no Redis. It is per-instance, so running two
 * engines behind a load balancer gives each its own allowance; that is the point at which
 * this should move to a shared store, and not before.
 */
import type { NextFunction, Response } from "express"
import { env } from "../config.js"
import { runtimeFlags } from "../runtime-flags.js"
import type { AuthRequest } from "../auth/middleware.js"

const WINDOW_MS = 60_000

type Window = { count: number; resetAt: number }

const windows = new Map<string, Window>()

/**
 * Drops windows that have expired.
 *
 * Called on a write rather than on a timer, so an idle app still does no work — the same
 * invariant the queue keeps. Without it the Map would hold an entry per user forever.
 */
function evictExpired(now: number): void {
  for (const [key, window] of windows) {
    if (window.resetAt <= now) windows.delete(key)
  }
}

let lastEvict = 0

/**
 * Counts one request against `key`, and says whether it may proceed.
 *
 * Exported for the tests: the limiter's arithmetic is worth checking without an Express
 * request in hand.
 */
export function consume(
  key: string,
  limit: number,
  now: number = Date.now(),
): { allowed: boolean; remaining: number; resetAt: number } {
  // Amortised tidying: at most once a window, and only while traffic is flowing.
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

/** Clears all counters. For tests, and for an admin switching the limiter back on. */
export function resetRateLimits(): void {
  windows.clear()
  lastEvict = 0
}

/**
 * Throttles the expensive routes, unless an admin has switched it off for a load test.
 *
 * Must run **after** `requireAuth`, since it reads the authenticated user. A request that
 * somehow arrives without one is let through rather than refused: this middleware's job is
 * metering, and inventing an authentication failure here would hide the real bug.
 */
export function rateLimitModelCalls() {
  return async (req: AuthRequest, res: Response, next: NextFunction) => {
    const { rateLimitEnabled } = await runtimeFlags()
    if (!rateLimitEnabled) return next()

    const userId = req.user?.id
    if (!userId) return next()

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
