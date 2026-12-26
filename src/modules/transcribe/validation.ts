import { z } from "zod"

export const transcribeQuerySchema = z.object({
  lang: z
    .string()
    .regex(/^[a-z]{2}$/, "lang must be a two-letter language code")
    .default("fi"),
})
