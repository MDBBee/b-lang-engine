/**
 * Request-shaping helpers shared by the three tool definition files.
 *
 * A leaf on purpose: it imports nothing. `registry.ts` is pulled in by `src/mcp/`, which
 * runs with no `DATABASE_URL`, so anything these files share must not reach `config.ts`
 * or the database — the same rule that keeps `core/llm/models.ts` DB-free.
 */

/** Read one key off an unknown JSON payload, without asserting its shape. */
export const field = (payload: unknown, key: string): unknown =>
  payload && typeof payload === "object" ? (payload as Record<string, unknown>)[key] : undefined

/** Build `?a=1&b=2`, skipping undefined values, with a leading `?` when non-empty. */
export function query(params: Record<string, string | undefined>): string {
  const search = new URLSearchParams()
  for (const [key, value] of Object.entries(params)) if (value) search.set(key, value)
  const text = search.toString()
  return text ? `?${text}` : ""
}

/** Escape one path segment. */
export const q = (id: string) => encodeURIComponent(id)
