import { eq, and, or } from "drizzle-orm"
import { db } from "../../core/database/index.js"
import { lectures, testSessions, testQuestions, tutorials } from "../../core/database/schema.js"
import { LLMClientFactory } from "../../core/llm/factory.js"
import type { CompletionUsage } from "openai/resources/completions"
import { QuestionCounter } from "./question-counter.js"
import { logDevelopmentEvent, logLLMResponse } from "../../core/logging.js"
import { apiKeyFor } from "../../core/llm/catalogue.js"
import { warmListeningAudio } from "./audio-warm.js"
import { getPromptBuilder, buildMixedPrompt } from "../../core/llm/prompts.js"
import type { Subtest, TestDifficulty } from "../../core/llm/prompts.js"
import { SUBTESTS } from "./validation.js"
import type { TestSkill } from "./validation.js"
import { verifyLectureAccess } from "../lectures/service.js"
import { getUserSettings } from "../settings/service.js"
import { withoutAnswerLeak } from "./situation.js"
import { lectureSharedWith } from "../shares/access.js"
import { TestError } from "./errors.js"
import { recordUsage } from "../limits/service.js"

interface GeneratedQuestion {
  type: "multiple_choice" | "true_false" | "open_ended" | "fill_blank"
  /** Only an "all" test asks for this; a single-skill test already knows its skill. */
  subtest?: string
  passage?: string
  /** Listening only: the Finnish line framing the recording, read before Play. */
  situation?: string
  question: string
  options?: string[]
  correctAnswer: string
}

/**
 * Resolve a correct answer that names an option by letter or number to the option itself.
 *
 * The browser submits the option's full text as the answer, so a `correctAnswer` of "A"
 * could never match and every multiple-choice question scored zero. The prompts now ask
 * for the option text, but models still answer with the letter often enough that the
 * stored question has to be repaired here rather than at scoring time.
 */
function resolveChoiceAnswer(options: string[] | undefined, correctAnswer: string): string {
  const answer = correctAnswer.trim()
  if (!options || options.length === 0) return answer
  if (options.some((option) => option.trim() === answer)) return answer

  const label = /^[(\[]?([A-Za-z0-9])[)\].:]?$/.exec(answer)?.[1]
  if (!label) return answer

  const index = /[0-9]/.test(label) ? Number(label) - 1 : label.toUpperCase().charCodeAt(0) - 65
  return options[index] ?? answer
}

/** Which skill a generated question belongs to, for an "all" test. */
function questionSkill(generated: GeneratedQuestion, sessionSkill: TestSkill): Subtest | null {
  if (sessionSkill !== "all") return null
  const claimed = generated.subtest?.trim().toLowerCase()
  if (claimed && (SUBTESTS as readonly string[]).includes(claimed)) return claimed as Subtest

  // A model that dropped the field still produced a question of some shape; map it to the
  // skill whose prompt asks for that shape so evaluation and progress stay meaningful.
  switch (generated.type) {
    case "fill_blank":
      return "spelling"
    case "open_ended":
      return "writing"
    default:
      return "reading"
  }
}

export async function getLectureContent(userId: string, lectureId: string): Promise<string> {
  const accessible = await verifyLectureAccess(userId, lectureId)
  if (!accessible) {
    throw new TestError("Lecture not found", "LECTURE_NOT_FOUND", 404)
  }

  const [tutorial] = await db
    .select()
    .from(tutorials)
    .where(eq(tutorials.lectureId, lectureId))
    .limit(1)

  if (!tutorial) {
    throw new TestError(
      "Tutorial must be generated before creating tests",
      "TEST_TUTORIAL_REQUIRED",
      400,
    )
  }

  return tutorial.content
}

/**
 * The lecture's name with the student's addition after it, which is what a test is
 * called. An empty addition leaves the lecture's name standing alone.
 */
export function composeTestName(lectureName: string, suffix?: string): string {
  const addition = suffix?.trim()
  return addition ? `${lectureName} — ${addition}` : lectureName
}

/**
 * Hooks a streaming caller passes in to follow the run.
 *
 * Without them generation behaves exactly as before, so the plain JSON route is
 * unchanged; with them the model's answer is reported question by question.
 */
export type GenerateTestHooks = {
  onStage?: (stage: "collecting" | "generating" | "saving", model?: string) => void
  /** Questions finished so far. Reset to a lower number when a retry restarts the array. */
  onProgress?: (done: number) => void
  signal?: AbortSignal
}

export async function generateTest(
  userId: string,
  lectureId: string,
  subtest: TestSkill,
  difficulty: TestDifficulty,
  questionCount: number,
  nameSuffix?: string,
  hooks?: GenerateTestHooks,
) {
  const [lecture] = await db
    .select({ name: lectures.name })
    .from(lectures)
    .where(
      and(
        eq(lectures.id, lectureId),
        // Same three ways in as getUserLectures: own, public, or privately accepted. A
        // recipient generating a test makes a test of their own and changes nothing here.
        or(
          eq(lectures.userId, userId),
          eq(lectures.isDefault, true),
          lectureSharedWith(userId, lectures.id),
        ),
      ),
    )
    .limit(1)
  if (!lecture) {
    throw new TestError("Lecture not found", "LECTURE_NOT_FOUND", 404)
  }

  const name = composeTestName(lecture.name, nameSuffix)

  // Checked before the model is called, not after: generating a test costs seconds and
  // credits, and refusing the name afterwards would waste both.
  const [clash] = await db
    .select({ id: testSessions.id })
    .from(testSessions)
    .where(and(eq(testSessions.userId, userId), eq(testSessions.name, name)))
    .limit(1)
  if (clash) {
    throw new TestError(
      `You already have a test called "${name}". Add something to tell them apart.`,
      "TEST_NAME_TAKEN",
      409,
    )
  }

  const content = await getLectureContent(userId, lectureId)

  // "all" is one call across the five skills, not five calls: a test the student waits
  // for in a dialog cannot afford five round trips.
  const promptBuilder = subtest === "all" ? buildMixedPrompt : getPromptBuilder(subtest)
  const prompt = promptBuilder(content, difficulty, questionCount)

  // The user's generation model from settings, resolved against the catalogue by
  // getUserSettings. It was hardcoded to `openrouter/free`, which survived that model
  // being deleted from the catalogue and ignored the user's choice entirely.
  const model = (await getUserSettings(userId)).generateModel
  if (!model) {
    throw new TestError(
      "No model in the catalogue can generate tests. Pick a generate model in Settings under AI tutor.",
      "NO_MODEL_AVAILABLE",
      409,
    )
  }

  // Through the factory, so the call gets the shared retry, Retry-After handling and
  // 429 backoff. A bare client made generation fail outright on the first rate limit.
  const factory = LLMClientFactory.getInstance()
  const openai = factory.getClient(await apiKeyFor(model))
  hooks?.onStage?.("generating", model)

  // Streamed so the questions can be counted as they arrive, which is the only way the
  // progress bar can show real work rather than a spinner. Still wrapped in
  // executeWithRetry: nothing but the running count reaches the browser mid-stream, so a
  // retry restarts the array safely — unlike evaluateTestStream, which forwards prose.
  let responseId: string | null = null
  let finishReason: string | null = null
  let usage: CompletionUsage | undefined
  let reportedModel = model

  const response = await factory
    .executeWithRetry(
      async () => {
        const counter = new QuestionCounter()
        let text = ""
        hooks?.onProgress?.(0)

        const stream = await openai.chat.completions.create(
          {
            model,
            messages: [
              {
                role: "system",
                content:
                  "You are a Finnish language test generator. Always respond with valid JSON only, no markdown formatting.",
              },
              {
                role: "user",
                content: prompt,
              },
            ],
            temperature: 0.7,
            stream: true,
            // Streaming drops `usage` from the body unless it is asked for explicitly, and
            // logLLMResponse reports token spend from it.
            stream_options: { include_usage: true },
          },
          hooks?.signal ? { signal: hooks.signal } : undefined,
        )

        for await (const chunk of stream) {
          const delta = chunk.choices[0]?.delta?.content
          if (delta) {
            text += delta
            hooks?.onProgress?.(counter.push(delta))
          }
          if (chunk.choices[0]?.finish_reason) finishReason = chunk.choices[0].finish_reason
          if (chunk.usage) usage = chunk.usage
          if (chunk.id) responseId = chunk.id
          if (chunk.model) reportedModel = chunk.model
        }
        return text
      },
      { model, operation: "tests.generate" },
    )
    .catch((error: unknown) => {
      logDevelopmentEvent("llm.request_failed", {
        operation: "tests.generate",
        model,
        error: error instanceof Error ? error.message : String(error),
      })
      throw error
    })

  logLLMResponse({
    operation: "tests.generate",
    model: reportedModel,
    responseId,
    finishReason,
    usage,
    content: response,
  })
  if (!response) {
    throw new TestError("Failed to generate test questions", "TEST_GENERATION_FAILED", 500)
  }

  // Parse JSON response
  let questions: GeneratedQuestion[]
  try {
    // Remove markdown code blocks if present
    const cleanedResponse = response.replace(/```json\n?|\n?```/g, "").trim()
    questions = JSON.parse(cleanedResponse)
  } catch (error) {
    throw new TestError("Failed to parse test questions", "TEST_PARSE_FAILED", 500)
  }

  if (!Array.isArray(questions) || questions.length === 0) {
    throw new TestError("Generated questions are invalid", "TEST_INVALID_QUESTIONS", 500)
  }

  hooks?.onStage?.("saving")

  // Create test session
  const [testSession] = await db
    .insert(testSessions)
    .values({
      userId,
      lectureId,
      name,
      subtest,
      difficulty,
      status: "in_progress",
    })
    .returning()

  // Insert questions
  const insertedQuestions = await db
    .insert(testQuestions)
    .values(
      questions.map((q) => ({
        sessionId: testSession.id,
        subtest: questionSkill(q, subtest),
        questionType: q.type,
        question: q.question,
        passage: q.passage || null,
        // Checked rather than trusted: the prompt asks for a framing line that does not
        // answer the question, and a leaking one would spend the student's single attempt.
        situation: withoutAnswerLeak(q.situation, q.options, q.correctAnswer),
        options: q.options || null,
        correctAnswer: resolveChoiceAnswer(q.options, q.correctAnswer),
      })),
    )
    .returning()

  // Recorded now rather than on the first Play, so the student never waits for synthesis.
  // Enqueued and forgotten: the test is already saved and stays usable either way.
  warmListeningAudio({
    userId,
    testName: name,
    questions: insertedQuestions,
    sessionSubtest: subtest,
  })

  // Charged here rather than in the route, so both the plain and the streaming caller
  // record exactly once, and only now that the questions are saved.
  await recordUsage(userId, "test")

  return {
    test: testSession,
    questions: insertedQuestions,
  }
}

/** What the examiner returns for one open-ended answer: the prose and the mark. */
