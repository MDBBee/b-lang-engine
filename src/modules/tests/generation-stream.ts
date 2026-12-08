/**
 * Test generation as a stream, so the student watches the questions arrive and can stop
 * the run instead of waiting on a spinner.
 *
 * The work itself is `generateTest`; this only wires its hooks to a run and reports the
 * result down the SSE connection. Keeping them apart is what lets the plain JSON route
 * stay exactly as it was.
 */
import type { Response } from "express"
import * as runs from "./generation-runs.js"
import { TestError } from "./errors.js"
import { generateTest } from "./generation.service.js"
import type { TestSkill } from "./validation.js"
import type { TestDifficulty } from "../../core/llm/prompts.js"

export type GenerateTestStreamInput = {
  lectureId: string
  subtest: TestSkill
  difficulty: TestDifficulty
  questionCount: number
  nameSuffix?: string
}

export async function streamTestGeneration(
  userId: string,
  input: GenerateTestStreamInput,
  res: Response,
): Promise<void> {
  const run = runs.startRun(userId, input.questionCount)
  runs.attach(run, res)

  try {
    const result = await generateTest(
      userId,
      input.lectureId,
      input.subtest,
      input.difficulty,
      input.questionCount,
      input.nameSuffix,
      {
        onStage: (stage, model) => runs.setStage(run, stage, model),
        onProgress: (done) => runs.setDone(run, done),
        signal: run.abort.signal,
      },
    )
    // The bar should read full before the panel disappears: the questions are saved, so
    // the count is no longer an estimate of anything.
    runs.setDone(run, result.questions.length)
    runs.finishRun(run, result)
  } catch (error) {
    // A cancel already told the browser and closed the stream, so there is nothing left
    // to report — the abort that surfaces here is the expected consequence of it.
    if (run.abort.signal.aborted) return

    runs.failRun(run, {
      code: error instanceof TestError ? error.code : "TEST_GENERATION_FAILED",
      message:
        error instanceof Error
          ? error.message
          : "The test could not be generated. Please try again.",
    })
  }
}
