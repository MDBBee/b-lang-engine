import { z } from "zod"
import { USER_ROLES } from "../../core/auth/roles.js"

/** The role column on `user` accepts one of `USER_ROLES`. Anything else is rejected. */
export const userRoleSchema = z.enum(USER_ROLES)

export const updateUserSchema = z
  .object({
    role: userRoleSchema.optional(),
  })
  .refine((input) => input.role !== undefined, {
    message: "Nothing to update.",
  })

export type UpdateUserInput = z.infer<typeof updateUserSchema>

/**
 * How long a block lasts, named rather than sent as an instant.
 *
 * The duration is a word and the engine turns it into a time, so a browser with a wrong
 * clock cannot set a block that has already expired or one that runs for a decade.
 */
export const BLOCK_DURATIONS = ["1h", "1d", "7d", "30d", "unlimited"] as const

export const blockUserSchema = z.object({
  duration: z.enum(BLOCK_DURATIONS),
})

export type BlockUserInput = z.infer<typeof blockUserSchema>
