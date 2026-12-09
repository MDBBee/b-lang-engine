/**
 * Test generation as a stream, so the student watches the questions arrive and can stop
 * the run instead of waiting on a spinner.
 *
 * The work itself is `generateTest`; this only wires its hooks to a run and reports the
 * result down the SSE connection. Keeping them apart is what lets the plain JSON route
 * stay exactly as it was.
 *
 * **The run is also a queued job**, following `tutorials/service.ts`: the job is the
 * durable record and the lane bound, while the SSE stream stays the transport. Before
 * this, a test generation was the one model call of the five user activities that nothing
 * limited — twenty students starting at once sent twenty requests to OpenRouter — and it
 * left no row behind, so a failure after the student navigated away was invisible.
 */
import type { Response } from "express"
import * as runs from "./generation-runs.js"
import { TestError } from "./errors.js"
import { generateTest } from "./generation.service.js"
import { cancelJob, enqueueJob } from "../../core/jobs/queue.js"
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

  // Wrapped, because the run is in the Map and attached to the client by now. A failed
  // insert would leave a run with nothing driving it, and `startRun` would then cancel
  // that corpse on the student's next attempt instead of the attempt simply working.
  let jobId: string
  try {
    const queued = await enqueueJob(
      {
        userId,
        type: "test-generate",
        label: `Test: ${input.subtest} (${input.questionCount})`,
        // Countable, unlike a tutorial: the questions arrive one at a time and
        // `onProgress` is called once per whole question, so the tray draws a real bar.
        total: input.questionCount,
      },
      async ({ onProgress }) => await driveTestRun(run, userId, input, onProgress),
    )
    jobId = queued.id

    // The tray's Cancel ends the run the same way the page's does — telling whoever is
    // watching and clearing the Map — rather than only aborting the model stream.
    //
    // Attached here and not inside the work, because the work does not run at all for a
    // job cancelled while it is still waiting for a lane slot: the queue would record the
    // cancel correctly and leave this run in the Map with its stream open, so the dialog
    // would spin for ever. Waiting is ordinary now that a lane's limit is an admin setting.
    queued.signal.addEventListener("abort", () => runs.cancelRun(userId))

    // And the race the other way: `startRun` cancels whatever run it replaces, but this
    // run's `jobId` was still null while the insert was in flight, so a replacement that
    // landed in that window could not have cancelled this job. Checked once, here.
    if (run.abort.signal.aborted) cancelJob(queued.id)
  } catch (error) {
    runs.failRun(run, {
      code: "TEST_NOT_QUEUED",
      message: error instanceof Error ? error.message : "Could not start the generation.",
    })
    throw error
  }

  run.jobId = jobId
}

/**
 * Drives one run to its end, and **throws if it did not finish**.
 *
 * Throwing is the whole point of this being separate. The old body caught every failure,
 * called `failRun` and returned normally — and the cancel path returned without even
 * that. Wrapped in a job, both would have recorded `done` over work that produced no
 * test, which is the silent failure this migration exists to end. `failRun` still reports
 * on the stream exactly as before; the throw is what reaches the `jobs` row.
 *
 * What it returns is a summary, not the test: `jobs.result` is shown verbatim in the
 * history panel, and the questions themselves are already saved rows.
 */
async function driveTestRun(
  run: runs.TestRun,
  userId: string,
  input: GenerateTestStreamInput,
  onProgress: (done: number) => void,
): Promise<{ testSessionId: string; questionCount: number; model: string | null }> {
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
        onProgress: (done) => {
          runs.setDone(run, done)
          onProgress(done)
        },
        signal: run.abort.signal,
      },
    )
    // The bar should read full before the panel disappears: the questions are saved, so
    // the count is no longer an estimate of anything.
    runs.setDone(run, result.questions.length)
    onProgress(result.questions.length)
    runs.finishRun(run, result)
    return {
      testSessionId: result.test.id,
      questionCount: result.questions.length,
      model: run.model,
    }
  } catch (error) {
    // A cancel already told the browser and closed the stream, so there is nothing left
    // to report — the abort that surfaces here is the expected consequence of it. It is
    // still thrown, because the queue reads a throw plus an aborted signal as
    // "cancelled"; returning normally would record it as finished work.
    if (run.abort.signal.aborted) {
      throw new TestError("Generation cancelled", "TEST_CANCELLED")
    }

    runs.failRun(run, {
      code: error instanceof TestError ? error.code : "TEST_GENERATION_FAILED",
      message:
        error instanceof Error
          ? error.message
          : "The test could not be generated. Please try again.",
    })
    throw error
  }
}
