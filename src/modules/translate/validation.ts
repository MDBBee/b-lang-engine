import { z } from "zod"

export const translateSchema = z.object({
  text: z.string().trim().min(1, "Write something to translate.").max(2000),
  from: z.enum(["en", "fi"]),
  level: z.enum(["normal", "medium", "advanced"]),
})

export type TranslateInput = z.infer<typeof translateSchema>
