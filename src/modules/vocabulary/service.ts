import { eq, and, desc, asc, lte, ilike, sql, isNull } from "drizzle-orm"
import { db } from "../../core/database/index.js"
import { vocabulary, vocabularyCollections } from "../../core/database/schema.js"
import { Card, Scheduler } from "@open-spaced-repetition/sm-2"
import type { ListVocabularyQuery } from "./validation.js"
import { generateVocabularyBreakdown, isEmptyBreakdownError, type BreakdownDepth } from "./breakdown.js"
import { generationModels } from "../settings/service.js"
import { isRateLimitError } from "../../core/llm/models.js"
import { logDevelopmentEvent } from "../../core/logging.js"

/** A provider-side 5xx: the next model in the chain may still work. */
function isTransientError(error: unknown): boolean {
  const status = error && typeof error === "object" ? (error as { status?: number }).status : undefined
  return !!status && status >= 500
}

export class VocabularyError extends Error {
  constructor(
    message: string,
    public code: string,
    public status: number = 400
  ) {
    super(message)
    this.name = "VocabularyError"
  }
}

export async function createVocabulary(
  userId: string,
  word: string,
  context: string,
  translation: string,
  collectionId?: string | null,
) {
  if (collectionId) await getVocabularyCollection(collectionId, userId)
  const [entry] = await db
    .insert(vocabulary)
    .values({
      userId,
      collectionId: collectionId ?? null,
      word,
      context,
      translation,
      nextReview: new Date(),
    })
    .returning()

  return entry
}

export async function getUserVocabulary(userId: string, filters: ListVocabularyQuery) {
  const conditions = [eq(vocabulary.userId, userId)]

  if (filters.q) {
    conditions.push(
      sql`(${ilike(vocabulary.word, `%${filters.q}%`)} OR ${ilike(vocabulary.translation, `%${filters.q}%`)})`
    )
  }

  if (filters.due) {
    conditions.push(lte(vocabulary.nextReview, new Date()))
  }

  if (filters.collectionId) {
    await getVocabularyCollection(filters.collectionId, userId)
    conditions.push(eq(vocabulary.collectionId, filters.collectionId))
  } else if (filters.unsorted) {
    conditions.push(isNull(vocabulary.collectionId))
  }

  const orderCol = filters.sort === "word" ? vocabulary.word
    : filters.sort === "nextReview" ? vocabulary.nextReview
    : vocabulary.createdAt

  const orderFn = filters.order === "asc" ? asc : desc

  const entries = await db
    .select()
    .from(vocabulary)
    .where(and(...conditions))
    .orderBy(orderFn(orderCol))

  return entries
}

export async function getVocabulary(id: string, userId: string) {
  const [entry] = await db
    .select()
    .from(vocabulary)
    .where(
      and(eq(vocabulary.id, id), eq(vocabulary.userId, userId))
    )
    .limit(1)

  if (!entry) {
    throw new VocabularyError("Vocabulary entry not found", "VOCAB_NOT_FOUND", 404)
  }

  return entry
}

export async function updateVocabulary(
  id: string,
  userId: string,
  updates: { word?: string; context?: string; translation?: string; collectionId?: string | null }
) {
  const existing = await getVocabulary(id, userId)
  if (updates.collectionId) await getVocabularyCollection(updates.collectionId, userId)

  const [updated] = await db
    .update(vocabulary)
    .set({
      ...(updates.word !== undefined && { word: updates.word }),
      ...(updates.context !== undefined && { context: updates.context }),
      ...(updates.translation !== undefined && { translation: updates.translation }),
      ...(updates.collectionId !== undefined && { collectionId: updates.collectionId }),
    })
    .where(eq(vocabulary.id, existing.id))
    .returning()

  return updated
}

export async function saveVocabularyBreakdown(id: string, userId: string, depth: BreakdownDepth) {
  const entry = await getVocabulary(id, userId)

  const models = await generationModels(userId, "tutorial")
  if (models.length === 0) {
    throw new VocabularyError("No model in the catalogue can generate a breakdown.", "NO_MODEL_AVAILABLE", 409)
  }

  // Walk the fallback chain like tutorial generation does: a model that reasons away its
  // whole budget, is rate limited, or 5xxes says nothing about the next one, so it is
  // skipped. Anything else (a bad key, a refusal) is a real failure and stops here.
  let result: Awaited<ReturnType<typeof generateVocabularyBreakdown>> | null = null
  let lastError: unknown = null
  for (const model of models) {
    try {
      result = await generateVocabularyBreakdown({
        word: entry.word,
        translation: entry.translation,
        context: entry.context,
        depth,
        model,
      })
      break
    } catch (error) {
      lastError = error
      if (isEmptyBreakdownError(error) || isRateLimitError(error) || isTransientError(error)) continue
      throw error
    }
  }
  if (!result) {
    logDevelopmentEvent("vocabulary.breakdown_failed", {
      wordId: entry.id,
      depth,
      models: models.length,
      error: lastError instanceof Error ? lastError.message : String(lastError),
    })
    throw new VocabularyError(
      "No model could write a breakdown for this word. Please try again.",
      "BREAKDOWN_FAILED",
      502,
    )
  }

  // The learner adds words they do not know, so the column starts empty and the agent's
  // gloss fills it — that gloss is what the flashcard reveals. A translation already
  // there is the learner's own, so regenerating a breakdown never overwrites it.
  const fillTranslation = !entry.translation.trim() && result.translation
    ? { translation: result.translation }
    : {}

  const [updated] = await db.update(vocabulary)
    .set({ breakdown: result.markdown, breakdownDepth: depth, ...fillTranslation })
    .where(eq(vocabulary.id, entry.id))
    .returning()
  return updated
}

export async function getUserVocabularyCollections(userId: string) {
  return db.select().from(vocabularyCollections)
    .where(eq(vocabularyCollections.userId, userId))
    .orderBy(asc(vocabularyCollections.name))
}

export async function getVocabularyCollection(id: string, userId: string) {
  const [collection] = await db.select().from(vocabularyCollections)
    .where(and(eq(vocabularyCollections.id, id), eq(vocabularyCollections.userId, userId)))
    .limit(1)

  if (!collection) throw new VocabularyError("Vocabulary folder not found", "COLLECTION_NOT_FOUND", 404)
  return collection
}

export async function createVocabularyCollection(userId: string, name: string) {
  const [duplicate] = await db.select({ id: vocabularyCollections.id }).from(vocabularyCollections)
    .where(and(eq(vocabularyCollections.userId, userId), sql`lower(${vocabularyCollections.name}) = lower(${name})`))
    .limit(1)
  if (duplicate) throw new VocabularyError("A folder with this name already exists", "COLLECTION_EXISTS", 409)

  const [collection] = await db.insert(vocabularyCollections)
    .values({ userId, name })
    .returning()
  return collection
}

export async function updateVocabularyCollection(id: string, userId: string, name: string) {
  const existing = await getVocabularyCollection(id, userId)
  const [duplicate] = await db.select({ id: vocabularyCollections.id }).from(vocabularyCollections)
    .where(and(eq(vocabularyCollections.userId, userId), sql`lower(${vocabularyCollections.name}) = lower(${name})`, sql`${vocabularyCollections.id} <> ${id}`))
    .limit(1)
  if (duplicate) throw new VocabularyError("A folder with this name already exists", "COLLECTION_EXISTS", 409)

  const [collection] = await db.update(vocabularyCollections).set({ name })
    .where(eq(vocabularyCollections.id, existing.id))
    .returning()
  return collection
}

export async function deleteVocabularyCollection(id: string, userId: string) {
  const existing = await getVocabularyCollection(id, userId)
  await db.delete(vocabularyCollections).where(eq(vocabularyCollections.id, existing.id))
}

export async function deleteVocabulary(id: string, userId: string) {
  const existing = await getVocabulary(id, userId)

  await db
    .delete(vocabulary)
    .where(eq(vocabulary.id, existing.id))

  return { success: true }
}

export async function getDueWords(userId: string) {
  const entries = await db
    .select()
    .from(vocabulary)
    .where(
      and(
        eq(vocabulary.userId, userId),
        lte(vocabulary.nextReview, new Date())
      )
    )
    .orderBy(asc(vocabulary.nextReview))

  return entries
}

export async function reviewVocabulary(id: string, userId: string, quality: number) {
  const entry = await getVocabulary(id, userId)

  const card = new Card(
    null,
    entry.repetitions,
    parseFloat(entry.easeFactor),
    entry.interval,
    entry.nextReview
  )

  const result = Scheduler.reviewCard(card, quality)

  const [updated] = await db
    .update(vocabulary)
    .set({
      repetitions: result.card.n,
      interval: result.card.I,
      easeFactor: result.card.EF.toString(),
      nextReview: result.card.due,
      lastReviewed: new Date(),
    })
    .where(eq(vocabulary.id, id))
    .returning()

  return updated
}
