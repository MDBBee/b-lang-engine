import { z } from "zod"
import { USER_ROLES } from "../../core/auth/roles.js"

export const userRoleSchema = z.enum(USER_ROLES)

export const updateUserSchema = z
  .object({
    role: userRoleSchema.optional(),
  })
  .refine((input) => input.role !== undefined, {
    message: "Nothing to update.",
  })

export type UpdateUserInput = z.infer<typeof updateUserSchema>

export const BLOCK_DURATIONS = ["1h", "1d", "7d", "30d", "unlimited"] as const

export const blockUserSchema = z.object({
  duration: z.enum(BLOCK_DURATIONS),
})

export type BlockUserInput = z.infer<typeof blockUserSchema>
