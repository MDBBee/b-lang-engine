/**
 * Response headers and the cross-site write check.
 *
 * Written by hand rather than pulled in with `helmet`: this is a JSON API and an HTML
 * page or two, so it needs four headers and one guard, and a dependency whose defaults
 * include a CSP would be a larger surface than the problem.
 */
import type { NextFunction, Request, Response } from "express"
import { env } from "../config.js"

/** Methods that can change something, and so are worth an origin check. */
const MUTATING = new Set(["POST", "PUT", "PATCH", "DELETE"])

/**
 * Headers every response carries.
 *
 * `X-Frame-Options`/`frame-ancestors` matter most for the engine-hosted `/device` page,
 * whose button hands an agent a bearer token with admin reach over the question bank.
 * Framing it does not work today — the session cookie is `sameSite: "lax"`, which
 * browsers withhold from cross-site frames, so a framed page renders signed out — but
 * that protection is one cookie attribute away from being gone, and this does not depend
 * on it. `frame-ancestors` is sent as a CSP of its own; no `script-src` is declared,
 * because the device page uses inline handlers and a policy that broke it would be worse
 * than none.
 */
export function securityHeaders() {
  return (_req: Request, res: Response, next: NextFunction) => {
    res.setHeader("X-Frame-Options", "DENY")
    res.setHeader("Content-Security-Policy", "frame-ancestors 'none'")
    res.setHeader("X-Content-Type-Options", "nosniff")
    res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin")
    // Nothing here uses a camera, a microphone or geolocation, so say so.
    res.setHeader("Permissions-Policy", "camera=(), microphone=(), geolocation=()")
    next()
  }
}

/** The origins allowed to make a cookie-authenticated write. Mirrors the CORS list. */
export function allowedOrigins(): string[] {
  const extra = env.CORS_EXTRA_ORIGINS
    ? env.CORS_EXTRA_ORIGINS.split(",").map((s) => s.trim()).filter(Boolean)
    : []
  const engineOrigin = env.ENGINE_PUBLIC_URL ?? `http://localhost:${env.PORT}`
  return [env.FRONTEND_URL, engineOrigin, ...extra]
}

function originOf(value: string): string | null {
  try {
    return new URL(value).origin
  } catch {
    return null
  }
}

/**
 * Refuses a mutating request that came from somewhere else.
 *
 * **Why this exists.** The session cookie is `sameSite: "lax"`, and that attribute is
 * currently the app's only CSRF defense — there are no CSRF tokens. Lax is genuinely
 * effective, but it is load-bearing in a way that is easy to undo: the app is deliberately
 * cross-origin (browser → engine), so the day the view and the engine sit on different
 * registrable domains, `sameSite: "none"` becomes necessary and every cookie-authenticated
 * write becomes forgeable. This check means that change is a cookie attribute, not a
 * security incident.
 *
 * CORS does not cover this. A cross-site form POST is *sent* regardless; CORS only hides
 * the response, which is no comfort for a request whose purpose is the side effect.
 *
 * Three deliberate exemptions:
 *
 * - **Bearer requests.** The MCP server authenticates with `Authorization: Bearer` and
 *   sends no `Origin`. A bearer token is not attached by a browser to a cross-site
 *   request, so it is not forgeable the way a cookie is.
 * - **`/api/auth/*`.** Better Auth runs its own origin check against `trustedOrigins`,
 *   and this router is mounted ahead of the body parser; duplicating it here risks
 *   disagreeing with it.
 * - **A request with no `Origin` and no `Referer`.** That is a non-browser client — curl,
 *   a test runner, a server-side `fetch` — which by definition carries no ambient cookie a
 *   third party could abuse. Browsers always send `Origin` on a cross-origin write.
 */
export function blockCrossSiteWrites() {
  const allowed = new Set(allowedOrigins().map((o) => originOf(o) ?? o))

  return (req: Request, res: Response, next: NextFunction) => {
    if (!MUTATING.has(req.method)) return next()
    if (req.path.startsWith("/api/auth/")) return next()

    const auth = req.headers.authorization
    if (auth && auth.toLowerCase().startsWith("bearer ")) return next()

    const origin = req.headers.origin
    const referer = req.headers.referer

    // No browser context at all: not a CSRF vector, since there is no ambient credential
    // a third-party page could have caused to be attached.
    if (!origin && !referer) return next()

    const candidate = origin ?? (referer ? originOf(referer) : null)
    if (candidate && allowed.has(candidate)) return next()

    res.status(403).json({
      error: "Cross-site request refused.",
      code: "CROSS_SITE_BLOCKED",
    })
  }
}
