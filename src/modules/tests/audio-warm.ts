/**
 * Recording a test's listening questions before anyone presses Play.
 *
 * Synthesis takes seconds, not milliseconds — about 2s for a sentence and 8s for a short
 * dialogue — so the first student to open a listening question used to watch a spinner for
 * the whole of it. Nothing about that work needs the student to be waiting for it: the
 * script is known the moment the test is saved. So it is done then, in the background, and
 * by the time the page opens every Play is a stored recording.
 *
 * Warming is deliberately *not* allowed to affect generation. It is enqueued and forgotten:
 * a test whose audio failed to record is still a working test, because `questionAudio` will
 * synthesise on demand exactly as it did before.
 */
import { eq } from "drizzle-orm"
import { db } from "../../core/database/index.js"
import { testQuestions } from "../../core/database/schema.js"
import { enqueueJob } from "../../core/jobs/queue.js"
import { logDevelopmentEvent } from "../../core/logging.js"
import { storeFinnishAudio, testAudioKeyFor } from "../../core/tts/cache.js"
import type { Voice } from "../../core/tts/voice.js"
import { ttsVoiceFor } from "../settings/service.js"
import { forgetUnusedAudio } from "./audio-cleanup.js"
import { comprehensionParagraphs, isComprehensionSkill, isHeardSkill } from "./validation.js"

/** The columns needed to find or make one question's recording.
 *
 * `sessionId` is here because a test owns its audio: the key is built under the test's own
 * prefix so the test can delete it. See `core/tts/cache.ts#testAudioKeyFor`.
 */
export type AudioQuestion = {
  id: string
  sessionId: string
  passage: string | null
  audioKey: string | null
}

/** The same, plus what decides whether the question is a listening one. */
type WarmQuestion = AudioQuestion & { subtest: string | null }

/**
 * This question's recording in the voice now in force, made and stored if it is missing.
 *
 * The stored key is recomputed and compared rather than simply trusted, because switching
 * TTS model in Settings has to change what the student hears — handing back the old key
 * would make the switch look as though it had done nothing. Recomputing costs no synthesis
 * and no round trip, which is why it is cheap enough to do on every request.
 *
 * Shared by the two callers — the warm job here and `questionAudio` on demand — so the
 * reasoning above cannot drift between them.
 */
export async function ensureAudioKey(
  question: AudioQuestion,
  voice: Voice,
): Promise<{ key: string; cached: boolean }> {
  const script = question.passage ?? ""
  const expected = testAudioKeyFor(question.sessionId, script, voice)
  if (question.audioKey === expected) return { key: expected, cached: true }

  const key = await storeFinnishAudio(script, voice, expected)
  await db.update(testQuestions).set({ audioKey: key }).where(eq(testQuestions.id, question.id))

  // Switching TTS voice re-records every listening question, which leaves the previous
  // recording in the bucket with nothing pointing at it — and the bucket cannot be listed,
  // so it could never be found again. The old key may still belong to another question
  // (same script, same old voice), which is why this asks rather than deletes outright.
  // Only after the row above has been updated, or the check would still see this question
  // naming it.
  if (question.audioKey && question.audioKey !== key) {
    await forgetUnusedAudio([question.audioKey])
  }

  return { key, cached: false }
}

/**
 * Records each paragraph of a comprehension text as well as the whole thing.
 *
 * The text has a player on the whole passage and one per paragraph, and a paragraph clip
 * is a different recording from the whole — the cache is keyed on the text, so slicing
 * the long one is not possible. Four short syntheses at generation time is the difference
 * between a paragraph button that plays and one that spins for ten seconds.
 *
 * Deliberately not written to any column: `audioKey` holds one key, which the whole
 * passage has the claim on. The clips are found again by rebuilding the same key from the
 * same text, exactly as `questionAudio` does. The cost of that is that nothing names them,
 * so a sweep has to recompute them to delete them — `regenerateTestAudio` is the one place
 * that does, and a voice change simply leaves them behind. They are small, and a leak is
 * better than a column per paragraph.
 */
async function warmParagraphs(
  sessionId: string,
  passage: string | null,
  voice: Voice,
): Promise<void> {
  for (const paragraph of comprehensionParagraphs(passage)) {
    await storeFinnishAudio(paragraph, voice, testAudioKeyFor(sessionId, paragraph, voice))
  }
}

/**
 * The questions worth recording: heard ones that have a script.
 *
 * A question carries its own skill only on an "all" test; elsewhere the session names it.
 * `isHeardSkill` rather than a comparison against "listening", so the listen-then-speak
 * skill is warmed too — it is the same recording with a spoken answer.
 */
function listeningScripts<T extends WarmQuestion>(questions: T[], sessionSubtest: string): T[] {
  return questions.filter(
    (question) =>
      isHeardSkill(question.subtest ?? sessionSubtest) && Boolean(question.passage?.trim()),
  )
}

/**
 * Records this test's listening questions in the background. Returns at once.
 *
 * Serial inside the job, and the `voice` lane allows two jobs at a time: synthesis is
 * CPU-bound on the local voice and rate-limited on a cloud one, so a twenty-question test
 * must not become twenty simultaneous requests.
 */
export function warmListeningAudio(input: {
  userId: string
  testName: string
  questions: WarmQuestion[]
  sessionSubtest: string
}): void {
  const scripts = listeningScripts(input.questions, input.sessionSubtest)
  // A reading or writing test has nothing to record, and an empty job would just leave
  // noise in the tray.
  if (scripts.length === 0) return

  void enqueueJob(
    {
      userId: input.userId,
      type: "tts-synthesize",
      label: `Recording audio: ${input.testName}`,
      total: scripts.length,
    },
    async ({ onProgress, signal }) => {
      // Resolved once: every question in a test is read by the same voice.
      const voice = await ttsVoiceFor(input.userId)
      let recorded = 0

      for (const question of scripts) {
        if (signal.aborted) break
        await ensureAudioKey(question, voice)
        // One test shares a single comprehension text across its comprehension questions,
        // so every pass after the first finds all four paragraphs already in the cache and
        // costs a HEAD apiece.
        if (isComprehensionSkill(question.subtest ?? input.sessionSubtest)) {
          await warmParagraphs(question.sessionId, question.passage, voice)
        }
        onProgress(++recorded)
      }

      return { recorded }
    },
  ).catch((error: unknown) => {
    // Only the `jobs` insert can fail here; the work itself records its own failure on the
    // row. Either way generation has already succeeded, so this is logged and dropped.
    logDevelopmentEvent("tts.warm_not_queued", {
      error: error instanceof Error ? error.message : String(error),
    })
  })
}
