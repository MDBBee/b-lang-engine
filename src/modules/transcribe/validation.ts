import { z } from "zod"

/**
 * The spoken language, as OpenRouter wants it: ISO-639-1, so the hook's `fi-FI` is cut to
 * its first part before it is sent. Defaulted rather than required, because every caller
 * in the app dictates Finnish.
 */
export const transcribeQuerySchema = z.object({
  lang: z
    .string()
    .regex(/^[a-z]{2}$/, "lang must be a two-letter language code")
    .default("fi"),
})
