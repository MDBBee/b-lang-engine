import { z } from "zod"

/**
 * The spoken language, as OpenRouter wants it: ISO-639-1, so the hook's `fi-FI` is cut to
 * its first part before it is sent. Defaulted rather than required, because every caller
 * in the app dictates Finnish.
 *
 * `auto` is the one value that is not a language: it asks the bundled Whisper to detect
 * one. It never reaches a cloud model, so it is not a code any provider has to know.
 */
export const transcribeQuerySchema = z.object({
  lang: z
    .string()
    .regex(/^(auto|[a-z]{2})$/, "lang must be a two-letter language code or auto")
    .default("fi"),
})
