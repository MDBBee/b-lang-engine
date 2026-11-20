import { z } from "zod"

/** The role column on `user` accepts `"user"` or `"admin"`. Anything else is rejected. */
export const userRoleSchema = z.enum(["user", "admin"])

export const updateUserSchema = z
  .object({
    role: userRoleSchema.optional(),
  })
  .refine((input) => input.role !== undefined, {
    message: "Nothing to update.",
  })

export type UpdateUserInput = z.infer<typeof updateUserSchema>
