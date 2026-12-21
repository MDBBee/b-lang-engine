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
import { generationModels } from "../settings/service.js"
import { isRateLimitError } from "../../core/llm/models.js"
import { logDevelopmentEvent } from "../../core/logging.js"

/** A provider-side 5xx: the next model in the chain may still work. */
function isTransientError(error: unknown): boolean {
  const status =
    error && typeof error === "object" ? (error as { status?: number }).status : undefined
  return !!status && status >= 500
}

/**
 * The provider will not serve this model to us — measured as
 * `404 This model is unavailable for free. The paid version is available now - use this
 * slug instead: …`, which is the stale-catalogue failure the project README warns about: a
 * model verified in the past that the provider has since withdrawn from the free tier.
 *
 * Permanent for that model and irrelevant to the next, so it is skipped rather than
 * thrown. Without this one stale row in `llm_models` ends the whole chain: measured, a
 * regenerate walked five models over 401s and then failed on `meta/muse-ember-1.1:free`
 * instead of trying the two models after it.
 */
function isModelUnavailableError(error: unknown): boolean {
  const status =
    error && typeof error === "object" ? (error as { status?: number }).status : undefined
  return status === 404
}

/**
 * The provider dropped the connection mid-answer, so there is no status at all — measured
 * as `TypeError: terminated` from undici, and as the SDK's own connection errors.
 *
 * It belongs in the skip list for the same reason a 5xx does: it says nothing about the
 * next model. `executeWithRetry` does not retry it, because it classifies anything without
 * a status as a client error and fails fast — so without this the chain stops on the first
 * flaky model. A deep breakdown now carries an example beside every inflected form, which
 * is long enough that a slow free model drops the socket: measured on
 * `nvidia/nemotron-3.5-super-vl:free`, which answered for a noun in 151s and terminated on
 * a verb at 210s.
 */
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

/** The word itself, lower-cased and trimmed — the key the shared table is unique on. */
function normalizeWord(word: string) {
  return word.trim().toLowerCase()
}

/**
 * The shared row for a word, creating it the first time anyone adds that word.
 *
 * `onConflictDoUpdate` with a no-op `set` rather than `onConflictDoNothing`: the latter
 * returns nothing when the row already exists, which would need a second select and
 * still race two people adding the same word at once.
 */
async function ensureVocabularyWord(word: string) {
  const normalized = normalizeWord(word)
  const [row] = await db
    .insert(vocabularyWords)
    .values({ word: normalized })
    .onConflictDoUpdate({ target: vocabularyWords.word, set: { word: normalized } })
    .returning()
  return row!
}

/**
 * The flat row every route answers with: the learner's own row joined to the shared word,
 * so the view sees one object and does not have to know the split.
 *
 * `breakdown` is the shared breakdown at the depth *this* learner chose — both depths are
 * stored for the whole app, and `vocabulary.breakdownDepth` is which of them they read.
 */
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

  const [created] = await db
    .insert(vocabulary)
    .values({
      userId,
      collectionId: collectionId ?? null,
      wordId: shared.id,
      // `word` and `translation` are the pre-split columns, kept notNull until the
      // migration that drops them. Nothing reads them — every read goes through
      // `entryColumns`, which takes both from the shared row.
      word: shared.word,
      translation: shared.translation,
      context,
      nextReview: new Date(),
    })
    .returning({ id: vocabulary.id })

  return getVocabulary(created!.id, userId)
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

/** The learner's row plus the whole shared word, for the writes that need both halves. */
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

/**
 * Only the folder. The word, its gloss and its breakdown describe the language, not the
 * learner, and one row now serves every user who has the word — so editing them here
 * would rewrite another learner's reference. Re-filing is the one thing that is the
 * learner's own; a wrong breakdown is fixed by regenerating it.
 */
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

/**
 * Give the learner the breakdown at `depth`, generating it only if the app does not have
 * one yet.
 *
 * One breakdown per word per depth serves everybody, so the first learner to ask pays for
 * the model call and every later one is answered from the row — free and instant. `force`
 * is the explicit regenerate, for when this file's prompt has improved and the stored
 * breakdown is from the old one; it replaces the shared copy for every user who has the
 * word, which is why it is a separate action and not what the Shallow/Deep buttons do.
 */
export async function saveVocabularyBreakdown(
  id: string,
  userId: string,
  depth: BreakdownDepth,
  force = false,
) {
  const { entry, shared } = await getEntryWithWord(id, userId)
  const column = depth === "deep" ? "deepBreakdown" : "shallowBreakdown"

  if (shared[column] && !force) {
    // Already written for the whole app: all this learner is choosing is which of the two
    // depths they read, so no model is called at all.
    await db.update(vocabulary).set({ breakdownDepth: depth }).where(eq(vocabulary.id, entry.id))
    return getVocabulary(entry.id, userId)
  }

  const models = await generationModels(userId, "tutorial")
  if (models.length === 0) {
    throw new VocabularyError(
      "No model in the catalogue can generate a breakdown.",
      "NO_MODEL_AVAILABLE",
      409,
    )
  }

  // Walk the fallback chain like tutorial generation does: a model that reasons away its
  // whole budget, is rate limited, or 5xxes says nothing about the next one, so it is
  // skipped. Anything else (a bad key, a refusal) is a real failure and stops here.
  let result: Awaited<ReturnType<typeof generateVocabularyBreakdown>> | null = null
  let lastError: unknown = null
  for (const model of models) {
    try {
      result = await generateVocabularyBreakdown({ word: shared.word, depth, model })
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
    throw new VocabularyError(
      "No model could write a breakdown for this word. Please try again.",
      "BREAKDOWN_FAILED",
      502,
    )
  }

  // The learner adds words they do not know, so the gloss arrives with the breakdown —
  // that gloss is what the flashcard reveals. A regenerate refreshes it too, since both
  // come out of the same call and describe the same word.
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
