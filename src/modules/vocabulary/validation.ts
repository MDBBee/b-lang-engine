import { z } from "zod"

export const createVocabularySchema = z.object({
  word: z.string().min(1, "Word is required").max(200, "Word too long"),
  context: z.string().max(2000, "Context too long").optional().default(""),
  collectionId: z.uuid().nullable().optional(),
})

export const generateBreakdownSchema = z.object({
  depth: z.enum(["deep", "shallow"]),
  force: z.boolean().optional().default(false),
})

export const updateVocabularySchema = z.object({
  collectionId: z.uuid().nullable().optional(),
})

export const listVocabularyQuerySchema = z.object({
  q: z.string().max(200, "Search query too long").optional(),
  sort: z.enum(["word", "created", "nextReview"]).default("created"),
  order: z.enum(["asc", "desc"]).default("desc"),
  due: z
    .enum(["true", "false"])
    .transform((v) => v === "true")
    .optional(),
  collectionId: z.uuid().optional(),
  unsorted: z
    .enum(["true", "false"])
    .transform((v) => v === "true")
    .optional(),
})

export const createVocabularyCollectionSchema = z.object({
  name: z.string().trim().min(1, "Folder name is required").max(80, "Folder name too long"),
})

export const reviewVocabularySchema = z.object({
  vocabularyId: z.uuid("Invalid vocabulary ID"),
  quality: z.number().int().min(0, "Quality must be 0-5").max(5, "Quality must be 0-5"),
})

export type ListVocabularyQuery = z.infer<typeof listVocabularyQuerySchema>
