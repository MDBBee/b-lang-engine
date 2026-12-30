import { eq, inArray } from "drizzle-orm"
import { db } from "../../core/database/index.js"
import { testQuestions } from "../../core/database/schema.js"
import { enqueueJob } from "../../core/jobs/queue.js"
import { logDevelopmentEvent } from "../../core/logging.js"
import { storeFinnishAudio, testAudioKeyFor, isTestOwnedAudio } from "../../core/tts/cache.js"
import type { Voice } from "../../core/tts/voice.js"
import { ttsVoiceFor } from "../settings/service.js"
import { comprehensionParagraphs, isComprehensionSkill, isHeardSkill } from "./validation.js"
import { forgetFile } from "../../core/storage/s3.js"

export type AudioQuestion = {
  id: string
  sessionId: string
  passage: string | null
  audioKey: string | null
}

type WarmQuestion = AudioQuestion & { subtest: string | null }

export async function ensureAudioKey(
  question: AudioQuestion,
  voice: Voice,
): Promise<{ key: string; cached: boolean }> {
  const script = question.passage ?? ""
  const expected = testAudioKeyFor(question.sessionId, script, voice)
  if (question.audioKey === expected) return { key: expected, cached: true }

  const key = await storeFinnishAudio(script, voice, expected)
  await db.update(testQuestions).set({ audioKey: key }).where(eq(testQuestions.id, question.id))

  if (question.audioKey && question.audioKey !== key) {
    await forgetUnusedAudio([question.audioKey])
  }

  return { key, cached: false }
}

async function warmParagraphs(
  sessionId: string,
  passage: string | null,
  voice: Voice,
): Promise<void> {
  for (const paragraph of comprehensionParagraphs(passage)) {
    await storeFinnishAudio(paragraph, voice, testAudioKeyFor(sessionId, paragraph, voice))
  }
}

function listeningScripts<T extends WarmQuestion>(questions: T[], sessionSubtest: string): T[] {
  return questions.filter(
    (question) =>
      isHeardSkill(question.subtest ?? sessionSubtest) && Boolean(question.passage?.trim()),
  )
}

export function warmListeningAudio(input: {
  userId: string
  testName: string
  questions: WarmQuestion[]
  sessionSubtest: string
}): void {
  const scripts = listeningScripts(input.questions, input.sessionSubtest)
  if (scripts.length === 0) return

  void enqueueJob(
    {
      userId: input.userId,
      type: "tts-synthesize",
      label: `Recording audio: ${input.testName}`,
      total: scripts.length,
    },
    async ({ onProgress, signal }) => {
      const voice = await ttsVoiceFor(input.userId)
      let recorded = 0

      for (const question of scripts) {
        if (signal.aborted) break
        await ensureAudioKey(question, voice)
        if (isComprehensionSkill(question.subtest ?? input.sessionSubtest)) {
          await warmParagraphs(question.sessionId, question.passage, voice)
        }
        onProgress(++recorded)
      }

      return { recorded }
    },
  ).catch((error: unknown) => {
    logDevelopmentEvent("tts.warm_not_queued", {
      error: error instanceof Error ? error.message : String(error),
    })
  })
}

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
