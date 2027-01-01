import type { Response } from "express"
import { describeModelFailure, isModelFailure, publicReason } from "../../core/llm/failure.js"
import * as runs from "./generation-runs.js"
import { TestError } from "./errors.js"
import { generateTest } from "./generation.service.js"
import { cancelJob, enqueueJob } from "../../core/jobs/queue.js"
import type { CreateTestInput } from "./validation.js"

export type GenerateTestStreamInput = CreateTestInput

export async function streamTestGeneration(
  userId: string,
  input: GenerateTestStreamInput,
  res: Response,
): Promise<void> {
  const run = runs.startRun(userId, input.questionCount)
  runs.attach(run, res)

  let jobId: string
  try {
    const queued = await enqueueJob(
      {
        userId,
        type: "test-generate",
        label: `Test: ${input.skills.join(", ")} (${input.questionCount})`,
        total: input.questionCount,
      },
      async ({ onProgress }) => await driveTestRun(run, userId, input, onProgress),
    )
    jobId = queued.id

    queued.signal.addEventListener("abort", () => runs.cancelRun(userId))

    if (run.abort.signal.aborted) cancelJob(queued.id)
  } catch (error) {
    runs.failRun(run, {
      code: "TEST_NOT_QUEUED",
      message: publicReason(error),
    })
    throw error
  }

  run.jobId = jobId
}

async function driveTestRun(
  run: runs.TestRun,
  userId: string,
  input: GenerateTestStreamInput,
  onProgress: (done: number) => void,
): Promise<{ testSessionId: string; questionCount: number; model: string | null }> {
  try {
    const result = await generateTest(userId, input, {
      onStage: (stage, model) => runs.setStage(run, stage, model),
      onProgress: (done) => {
        runs.setDone(run, done)
        onProgress(done)
      },
      signal: run.abort.signal,
    })
    runs.setDone(run, result.questions.length)
    onProgress(result.questions.length)
    runs.finishRun(run, result)
    return {
      testSessionId: result.test.id,
      questionCount: result.questions.length,
      model: run.model,
    }
  } catch (error) {
    if (run.abort.signal.aborted) {
      throw new TestError("Generation cancelled", "TEST_CANCELLED")
    }

    runs.failRun(run, {
      code: error instanceof TestError ? error.code : "TEST_GENERATION_FAILED",
      message: isModelFailure(error)
        ? describeModelFailure(run.model ?? "The selected AI model", error).message
        : publicReason(error),
    })
    throw error
  }
}
