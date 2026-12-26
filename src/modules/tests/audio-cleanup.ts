import { inArray } from "drizzle-orm"
import { db } from "../../core/database/index.js"
import { testQuestions } from "../../core/database/schema.js"
import { forgetFile } from "../../core/storage/s3.js"
import { isTestOwnedAudio } from "../../core/tts/cache.js"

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
