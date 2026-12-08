/**
 * The three roles, in order of privilege.
 *
 * `pro` sits between the other two: it is an ordinary learner who may choose their own
 * models and gets a larger generation allowance. Everything an admin alone may do stays
 * `requireAdmin` — this is not a second tier of administration.
 */
export const USER_ROLES = ["user", "pro", "admin"] as const

export type UserRole = (typeof USER_ROLES)[number]

/**
 * Whether a role may do what `pro` may do. An admin always may: the roles are a ladder,
 * so every `pro` capability is also an `admin` capability without being listed twice.
 */
export function isProOrAdmin(role: string | null | undefined): boolean {
  return role === "pro" || role === "admin"
}
