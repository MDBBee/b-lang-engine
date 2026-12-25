/**
 * The three roles, in order of privilege.
 *
 * `pro` sits between the other two: an ordinary learner with a model lock and a generation
 * allowance of its own. Everything an admin alone may do stays
 * `requireAdmin` — this is not a second tier of administration.
 */
export const USER_ROLES = ["user", "pro", "admin"] as const

export type UserRole = (typeof USER_ROLES)[number]
