/**
 * Removing stored recordings once nothing refers to them.
 *
 * A test's recording lives under that test's own prefix and is content-addressed within
 * it, so two questions of one test sharing a script are one object. Deleting it because
 * *one* of those rows has gone would silence the other.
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
import { isTestOwnedAudio } from "../../core/tts/cache.js"

/**
 * Deletes each of these recordings that no surviving question refers to.
 *
 * Takes nullables so callers can pass `audioKey` columns straight in — most questions are
 * reading or writing ones and have none.
 *
 * A key outside the tests' own prefix is skipped and never deleted. Those are the shared
 * app-wide recordings — the grammar reference and lecture vocabulary use them and keep no
 * row naming what they use, so the reference count below cannot see them and would read
 * "unused" for something in daily service. Rows written before test audio moved under its
 * own prefix still name such keys; they are left in the bucket deliberately. An orphan
 * costs storage, and the alternative costs somebody their audio with no way to find out.
 */
export async function forgetUnusedAudio(keys: (string | null | undefined)[]): Promise<void> {
  const candidates = [
    ...new Set(keys.filter((key): key is string => !!key && isTestOwnedAudio(key))),
  ]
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
