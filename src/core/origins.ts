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
  const entries = (value ?? '')
    .split(',')
    .map((entry) => entry.trim().replace(/\/$/, ''))
    .filter(Boolean);
  return entries.length > 0 ? entries : [fallback];
}

function isLocal(origin: string): boolean {
  return origin.includes('localhost') || origin.includes('127.0.0.1');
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
    nodeEnv === 'production'
      ? origins.find((origin) => !isLocal(origin))
      : origins.find(isLocal);
  return wanted ?? origins[0];
}
