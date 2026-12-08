/**
 * One variable per side, listing every origin that side is reachable at.
 *
 * `FRONTEND_URL` and `ENGINE_PUBLIC_URL` each take a comma-separated list, so the same
 * value can be used on a laptop and in production. This replaced `CORS_EXTRA_ORIGINS`,
 * which held the same kind of value in a second place and made it easy to widen CORS while
 * leaving Better Auth's own origin check behind.
 *
 * Two uses still need exactly **one** origin, and cannot take a list: the OAuth
 * `redirect_uri` sent to Google and GitHub, and the host in a password-reset email. Hence
 * the pick below.
 */

/** Splits a comma-separated list, falling back to one origin when it is empty. */
export function parseOrigins(value: string | undefined, fallback: string): string[] {
  const entries = (value ?? "")
    .split(",")
    .map((entry) => entry.trim().replace(/\/$/, ""))
    .filter(Boolean)
  return entries.length > 0 ? entries : [fallback]
}

function isLocal(origin: string): boolean {
  return origin.includes("localhost") || origin.includes("127.0.0.1")
}

/**
 * The one origin to use where only one is allowed: the public one in production, the
 * localhost one anywhere else.
 *
 * Checked against `production` rather than `development` because `test` — which the
 * testing switches require — also runs on a laptop. Order within the list decides ties
 * only; which *kind* of origin is chosen does not depend on it, so a list written in
 * either order behaves correctly in both environments.
 */
export function pickOrigin(origins: string[], nodeEnv: string): string {
  const wanted =
    nodeEnv === "production" ? origins.find((origin) => !isLocal(origin)) : origins.find(isLocal)
  return wanted ?? origins[0]
}

/**
 * The `Domain` to put on a cookie, or `null` to leave it off and let the browser scope the
 * cookie to the host that set it.
 *
 * A browser **discards** a `Set-Cookie` whose `Domain` is not the host it is talking to, or
 * a parent of it. So `COOKIE_DOMAIN=example.com` on an engine answering at `localhost`
 * does not merely fail to widen the cookie — every cookie the engine sets is thrown away
 * on arrival, and a sign-in appears to succeed and then immediately asks to sign in again.
 * Measured: `Domain=bobbyugbebor.store` from `http://localhost:3001` on 2026-12-08.
 *
 * Hence the check is the browser's own rule, not `NODE_ENV`: the domain is applied exactly
 * when it would be accepted. On localhost it is dropped and the cookie becomes host-only,
 * which is what makes `localhost:3000` and `localhost:3001` share a session — `SameSite`
 * ignores the port, and a host-only cookie on `localhost` is sent to both.
 */
export function cookieDomainFor(domain: string | undefined, engineOrigin: string): string | null {
  if (!domain) return null

  // A leading dot is legal and historically meant "and subdomains", which is now the
  // default. Compare without it, but hand back what was configured.
  const wanted = domain.trim().replace(/^\./, "").toLowerCase()
  if (!wanted) return null

  let host: string
  try {
    host = new URL(engineOrigin).hostname.toLowerCase()
  } catch {
    return null
  }

  return host === wanted || host.endsWith(`.${wanted}`) ? domain.trim() : null
}
