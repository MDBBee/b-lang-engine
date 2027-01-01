import { eq, and, desc, asc, lte, ilike, sql, isNull } from "drizzle-orm"
import { db } from "../../core/database/index.js"
import { vocabulary, vocabularyCollections, vocabularyWords } from "../../core/database/schema.js"
import { Card, Scheduler } from "@open-spaced-repetition/sm-2"
import type { ListVocabularyQuery } from "./validation.js"
import {
  generateVocabularyBreakdown,
  isEmptyBreakdownError,
  type BreakdownDepth,
} from "./breakdown.js"
import { generationModels, thinkingFor } from "../settings/service.js"
import { isModelFailure } from "../../core/llm/failure.js"
import { isRateLimitError } from "../../core/llm/models.js"
import { logDevelopmentEvent } from "../../core/logging.js"

function isTransientError(error: unknown): boolean {
  const status =
    error && typeof error === "object" ? (error as { status?: number }).status : undefined
  return !!status && status >= 500
}

function isModelUnavailableError(error: unknown): boolean {
  const status =
    error && typeof error === "object" ? (error as { status?: number }).status : undefined
  return status === 404
}

function isConnectionError(error: unknown): boolean {
  if (!(error instanceof Error)) return false
  return (
    error.name === "APIConnectionError" ||
    error.name === "APIConnectionTimeoutError" ||
    error.message === "terminated" ||
    error.message === "fetch failed"
  )
}

export class VocabularyError extends Error {
  constructor(
    message: string,
    public code: string,
    public status: number = 400,
  ) {
    super(message)
    this.name = "VocabularyError"
  }
}

function normalizeWord(word: string) {
  return word.trim().toLowerCase()
}

async function ensureVocabularyWord(word: string) {
  const normalized = normalizeWord(word)
  const [row] = await db
    .insert(vocabularyWords)
    .values({ word: normalized })
    .onConflictDoUpdate({ target: vocabularyWords.word, set: { word: normalized } })
    .returning()
  return row!
}

const entryColumns = {
  id: vocabulary.id,
  userId: vocabulary.userId,
  collectionId: vocabulary.collectionId,
  word: vocabularyWords.word,
  context: vocabulary.context,
  translation: vocabularyWords.translation,
  breakdown: sql<
    string | null
  >`case when ${vocabulary.breakdownDepth} = 'deep' then ${vocabularyWords.deepBreakdown} else ${vocabularyWords.shallowBreakdown} end`,
  breakdownDepth: vocabulary.breakdownDepth,
  repetitions: vocabulary.repetitions,
  easeFactor: vocabulary.easeFactor,
  interval: vocabulary.interval,
  nextReview: vocabulary.nextReview,
  lastReviewed: vocabulary.lastReviewed,
  createdAt: vocabulary.createdAt,
}

function selectEntries() {
  return db
    .select(entryColumns)
    .from(vocabulary)
    .innerJoin(vocabularyWords, eq(vocabulary.wordId, vocabularyWords.id))
}

export async function createVocabulary(
  userId: string,
  word: string,
  context: string,
  collectionId?: string | null,
) {
  if (collectionId) await getVocabularyCollection(collectionId, userId)
  const shared = await ensureVocabularyWord(word)

  const [existing] = await db
    .select({ id: vocabulary.id })
    .from(vocabulary)
    .where(and(eq(vocabulary.userId, userId), eq(vocabulary.wordId, shared.id)))
    .limit(1)

  if (existing) return { entry: await getVocabulary(existing.id, userId), created: false }

  const [created] = await db
    .insert(vocabulary)
    .values({
      userId,
      collectionId: collectionId ?? null,
      wordId: shared.id,
      word: shared.word,
      translation: shared.translation,
      context,
      nextReview: new Date(),
    })
    .returning({ id: vocabulary.id })

  return { entry: await getVocabulary(created!.id, userId), created: true }
}

export async function getUserVocabulary(userId: string, filters: ListVocabularyQuery) {
  const conditions = [eq(vocabulary.userId, userId)]

  if (filters.q) {
    conditions.push(
      sql`(${ilike(vocabularyWords.word, `%${filters.q}%`)} OR ${ilike(vocabularyWords.translation, `%${filters.q}%`)})`,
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

  const orderCol =
    filters.sort === "word"
      ? vocabularyWords.word
      : filters.sort === "nextReview"
        ? vocabulary.nextReview
        : vocabulary.createdAt

  const orderFn = filters.order === "asc" ? asc : desc

  return selectEntries()
    .where(and(...conditions))
    .orderBy(orderFn(orderCol))
}

export async function getVocabulary(id: string, userId: string) {
  const [entry] = await selectEntries()
    .where(and(eq(vocabulary.id, id), eq(vocabulary.userId, userId)))
    .limit(1)

  if (!entry) {
    throw new VocabularyError("Vocabulary entry not found", "VOCAB_NOT_FOUND", 404)
  }

  return entry
}

async function getEntryWithWord(id: string, userId: string) {
  const [row] = await db
    .select({ entry: vocabulary, shared: vocabularyWords })
    .from(vocabulary)
    .innerJoin(vocabularyWords, eq(vocabulary.wordId, vocabularyWords.id))
    .where(and(eq(vocabulary.id, id), eq(vocabulary.userId, userId)))
    .limit(1)

  if (!row) throw new VocabularyError("Vocabulary entry not found", "VOCAB_NOT_FOUND", 404)
  return row
}

export async function updateVocabulary(
  id: string,
  userId: string,
  updates: { collectionId?: string | null },
) {
  const existing = await getVocabulary(id, userId)
  if (updates.collectionId) await getVocabularyCollection(updates.collectionId, userId)

  if (updates.collectionId !== undefined) {
    await db
      .update(vocabulary)
      .set({ collectionId: updates.collectionId })
      .where(eq(vocabulary.id, existing.id))
  }

  return getVocabulary(existing.id, userId)
}

export async function mayOverwriteBreakdown(
  id: string,
  userId: string,
  depth: BreakdownDepth,
  force: boolean,
  role: string | null | undefined,
): Promise<boolean> {
  if (!force || role === "pro" || role === "admin") return force

  const { shared } = await getEntryWithWord(id, userId)
  if (shared[depth === "deep" ? "deepBreakdown" : "shallowBreakdown"]) {
    throw new VocabularyError(
      "Only Pro accounts can regenerate a breakdown that already exists.",
      "PRO_REQUIRED",
      403,
    )
  }
  return false
}

export async function saveVocabularyBreakdown(
  id: string,
  userId: string,
  depth: BreakdownDepth,
  force = false,
  signal?: AbortSignal,
) {
  const { entry, shared } = await getEntryWithWord(id, userId)
  const column = depth === "deep" ? "deepBreakdown" : "shallowBreakdown"

  if (shared[column] && !force) {
    await db.update(vocabulary).set({ breakdownDepth: depth }).where(eq(vocabulary.id, entry.id))
    return getVocabulary(entry.id, userId)
  }

  const effort = await thinkingFor(userId, "generate")
  const models = await generationModels(userId, "tutorial")
  if (models.length === 0) {
    throw new VocabularyError(
      "No model in the catalogue can generate a breakdown.",
      "NO_MODEL_AVAILABLE",
      409,
    )
  }

  let result: Awaited<ReturnType<typeof generateVocabularyBreakdown>> | null = null
  let lastError: unknown = null
  for (const model of models) {
    signal?.throwIfAborted()
    try {
      result = await generateVocabularyBreakdown({
        word: shared.word,
        depth,
        model,
        effort,
        signal,
      })
      break
    } catch (error) {
      lastError = error
      if (
        isEmptyBreakdownError(error) ||
        isRateLimitError(error) ||
        isTransientError(error) ||
        isConnectionError(error) ||
        isModelUnavailableError(error)
      )
        continue
      throw error
    }
  }
  if (!result) {
    logDevelopmentEvent("vocabulary.breakdown_failed", {
      word: shared.word,
      depth,
      models: models.length,
      error: lastError instanceof Error ? lastError.message : String(lastError),
    })
    if (isModelFailure(lastError)) throw lastError
    throw new VocabularyError(
      "No model could write a breakdown for this word. Please try again.",
      "BREAKDOWN_FAILED",
      502,
    )
  }

  signal?.throwIfAborted()

  const gloss =
    result.translation && (force || !shared.translation.trim())
      ? { translation: result.translation }
      : {}

  await db
    .update(vocabularyWords)
    .set({ [column]: result.markdown, ...gloss })
    .where(eq(vocabularyWords.id, shared.id))

  await db.update(vocabulary).set({ breakdownDepth: depth }).where(eq(vocabulary.id, entry.id))

  return getVocabulary(entry.id, userId)
}

export async function getUserVocabularyCollections(userId: string) {
  return db
    .select()
    .from(vocabularyCollections)
    .where(eq(vocabularyCollections.userId, userId))
    .orderBy(asc(vocabularyCollections.name))
}

export async function getVocabularyCollection(id: string, userId: string) {
  const [collection] = await db
    .select()
    .from(vocabularyCollections)
    .where(and(eq(vocabularyCollections.id, id), eq(vocabularyCollections.userId, userId)))
    .limit(1)

  if (!collection)
    throw new VocabularyError("Vocabulary folder not found", "COLLECTION_NOT_FOUND", 404)
  return collection
}

export async function createVocabularyCollection(userId: string, name: string) {
  const [duplicate] = await db
    .select({ id: vocabularyCollections.id })
    .from(vocabularyCollections)
    .where(
      and(
        eq(vocabularyCollections.userId, userId),
        sql`lower(${vocabularyCollections.name}) = lower(${name})`,
      ),
    )
    .limit(1)
  if (duplicate)
    throw new VocabularyError("A folder with this name already exists", "COLLECTION_EXISTS", 409)

  const [collection] = await db.insert(vocabularyCollections).values({ userId, name }).returning()
  return collection
}

export async function deleteVocabulary(id: string, userId: string) {
  const existing = await getVocabulary(id, userId)

  await db.delete(vocabulary).where(eq(vocabulary.id, existing.id))

  return { success: true }
}

export async function reviewVocabulary(id: string, userId: string, quality: number) {
  const entry = await getVocabulary(id, userId)

  const card = new Card(
    null,
    entry.repetitions,
    parseFloat(entry.easeFactor),
    entry.interval,
    entry.nextReview,
  )

  const result = Scheduler.reviewCard(card, quality)

  await db
    .update(vocabulary)
    .set({
      repetitions: result.card.n,
      interval: result.card.I,
      easeFactor: result.card.EF.toString(),
      nextReview: result.card.due,
      lastReviewed: new Date(),
    })
    .where(eq(vocabulary.id, id))

  return getVocabulary(id, userId)
}
