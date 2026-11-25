import { z } from "zod"

export const createVocabularySchema = z.object({
  word: z.string().min(1, "Word is required").max(200, "Word too long"),
  context: z.string().max(2000, "Context too long").optional().default(""),
  // The learner adds a word they do not know, so they cannot supply its meaning: the
  // breakdown agent writes it and `saveVocabularyBreakdown` fills this in afterwards.
  translation: z.string().max(500, "Translation too long").optional().default(""),
  // A folder is only a logical box ("Taxi vocab"), so it is optional; a word without
  // one shows under Unsorted.
  collectionId: z.string().uuid().nullable().optional(),
})

export const generateBreakdownSchema = z.object({
  depth: z.enum(["deep", "shallow"]),
})

export const updateVocabularySchema = z.object({
  word: z.string().min(1, "Word is required").max(200, "Word too long").optional(),
  context: z.string().max(2000, "Context too long").optional(),
  translation: z.string().min(1, "Translation is required").max(500, "Translation too long").optional(),
  collectionId: z.string().uuid().nullable().optional(),
})

export const listVocabularyQuerySchema = z.object({
  q: z.string().max(200, "Search query too long").optional(),
  sort: z.enum(["word", "created", "nextReview"]).default("created"),
  order: z.enum(["asc", "desc"]).default("desc"),
  due: z.enum(["true", "false"]).transform((v) => v === "true").optional(),
  collectionId: z.string().uuid().optional(),
  unsorted: z.enum(["true", "false"]).transform((v) => v === "true").optional(),
})

export const createVocabularyCollectionSchema = z.object({
  name: z.string().trim().min(1, "Folder name is required").max(80, "Folder name too long"),
})

export const updateVocabularyCollectionSchema = createVocabularyCollectionSchema

export const reviewVocabularySchema = z.object({
  vocabularyId: z.string().uuid("Invalid vocabulary ID"),
  quality: z.number().int().min(0, "Quality must be 0-5").max(5, "Quality must be 0-5"),
})

export type CreateVocabularyInput = z.infer<typeof createVocabularySchema>
export type UpdateVocabularyInput = z.infer<typeof updateVocabularySchema>
export type ListVocabularyQuery = z.infer<typeof listVocabularyQuerySchema>
