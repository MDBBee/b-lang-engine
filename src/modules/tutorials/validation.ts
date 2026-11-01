import { z } from "zod"

export const updateTutorialSchema = z.object({
  content: z.string().min(1).max(100000),
})

export type UpdateTutorialInput = z.infer<typeof updateTutorialSchema>
