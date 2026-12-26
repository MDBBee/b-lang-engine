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

export function pickOrigin(origins: string[], nodeEnv: string): string {
  const wanted =
    nodeEnv === "production" ? origins.find((origin) => !isLocal(origin)) : origins.find(isLocal)
  return wanted ?? origins[0]
}

export function cookieDomainFor(domain: string | undefined, engineOrigin: string): string | null {
  if (!domain) return null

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
