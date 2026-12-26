import { USER_ROLES, type UserRole } from "../../core/auth/roles.js"

export type TierRole = Exclude<UserRole, "admin">

export const TIER_ROLES: readonly TierRole[] = USER_ROLES.filter(
  (role): role is TierRole => role !== "admin",
)

export function tierRowId(role: string): string {
  return `__${role}_tier__`
}

export function isTierRole(role: string): role is TierRole {
  return (TIER_ROLES as readonly string[]).includes(role)
}

export type ModelChoice = { provider: string; model: string }

export type Candidate<T> = { value: T; model: string; allowed: boolean }

export function pickDefault<T>(candidates: Array<Candidate<T>>, fallback: T): T {
  const hit = candidates.find((candidate) => candidate.model && candidate.allowed)
  return hit ? hit.value : fallback
}
