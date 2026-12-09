/**
 * Removing stored recordings once nothing refers to them.
 *
 * A recording is content-addressed — `sha256(voiceVersion|text)` — so the same key is
 * deliberately shared: two questions with the same script are one object, and
 * `copyTestForUser` hands a recipient's copy the key the original already had. Deleting an
 * object because *one* row that named it has gone would therefore silence a question
 * belonging to somebody else.
 *
 * So a key is only forgotten once no `test_questions` row still names it, and the check
 * has to run **after** the rows are deleted and the transaction committed: asked any
 * earlier it would still see the rows on their way out and keep every object. A rolled-back
 * delete must leave the bucket untouched, which is the other half of the same rule.
 *
 * Being wrong in the safe direction costs one re-synthesis: `ensureAudioKey` remakes
 * anything missing on the next Play. Being wrong the other way is permanent, because the
 * bucket has no `s3:ListBucket` and nothing can enumerate what was left behind.
 */
import { inArray } from "drizzle-orm"
import { db } from "../../core/database/index.js"
import { testQuestions } from "../../core/database/schema.js"
import { forgetFile } from "../../core/storage/s3.js"

/**
 * Deletes each of these recordings that no surviving question refers to.
 *
 * Takes nullables so callers can pass `audioKey` columns straight in — most questions are
 * reading or writing ones and have none.
 */
export async function forgetUnusedAudio(keys: (string | null | undefined)[]): Promise<void> {
  const candidates = [...new Set(keys.filter((key): key is string => Boolean(key)))]
  if (candidates.length === 0) return

  const stillNamed = await db
    .select({ audioKey: testQuestions.audioKey })
    .from(testQuestions)
    .where(inArray(testQuestions.audioKey, candidates))
  const used = new Set(stillNamed.map((row) => row.audioKey))

  for (const key of candidates) {
    if (used.has(key)) continue
    await forgetFile(key, "listening audio")
  }
}
