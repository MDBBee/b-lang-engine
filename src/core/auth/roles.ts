export const USER_ROLES = ["user", "pro", "admin"] as const

export type UserRole = (typeof USER_ROLES)[number]
