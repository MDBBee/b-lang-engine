import { describe, expect, it } from "vitest"
import type { Response } from "express"
import * as runs from "./runs.js"

/** A response that records the SSE frames written to it. */
function fakeResponse() {
  const frames: { event: string; data: Record<string, unknown> }[] = []
  let ended = false
  let onClose: (() => void) | null = null

  const res = {
    setHeader: () => res,
    flushHeaders: () => undefined,
    write: (frame: string) => {
      const event = /event: (.+)/.exec(frame)?.[1] ?? ""
      const data = /data: (.+)/.exec(frame)?.[1] ?? "{}"
      frames.push({ event, data: JSON.parse(data) })
      return true
    },
    end: () => {
      ended = true
    },
    on: (name: string, handler: () => void) => {
      if (name === "close") onClose = handler
      return res
    },
  } as unknown as Response

  return {
    res,
    frames,
    events: () => frames.map((frame) => frame.event),
    isEnded: () => ended,
    disconnect: () => onClose?.(),
  }
}

describe("tutorial runs", () => {
  it("opens an attachment with a snapshot of the run so far", () => {
    const run = runs.startRun("lecture-snapshot", "user-1")
    runs.setStage(run, "generating", "model-a")
    runs.appendContent(run, "Hei! ")
    runs.appendContent(run, "Tämä on oppitunti.")
    runs.addWarning(run, "Model x rate limited")

    const late = fakeResponse()
    runs.attach(run, late.res)

    expect(late.events()).toEqual(["snapshot"])
    expect(late.frames[0].data).toMatchObject({
      stage: "generating",
      model: "model-a",
      content: "Hei! Tämä on oppitunti.",
      warnings: ["Model x rate limited"],
    })

    runs.failRun(run, { code: "X", message: "cleanup", retryable: false })
  })

  it("gives a late subscriber the checkpoint once and later chunks live", () => {
    const run = runs.startRun("lecture-resume", "user-1")
    runs.appendContent(run, "first ")

    const late = fakeResponse()
    runs.attach(run, late.res)
    runs.appendContent(run, "second")

    const snapshot = late.frames[0].data.content as string
    const streamed = late.frames
      .filter((frame) => frame.event === "content")
      .map((frame) => frame.data.chunk as string)
      .join("")

    // The resumed panel renders snapshot + everything after it, with nothing doubled.
    expect(snapshot + streamed).toBe("first second")

    runs.failRun(run, { code: "X", message: "cleanup", retryable: false })
  })

  it("keeps generating for the remaining subscribers when one leaves", () => {
    const run = runs.startRun("lecture-leave", "user-1")
    const leaving = fakeResponse()
    const staying = fakeResponse()
    runs.attach(run, leaving.res)
    runs.attach(run, staying.res)

    leaving.disconnect()
    runs.appendContent(run, "written after the first listener left")

    expect(leaving.events()).toEqual(["snapshot"])
    expect(staying.events()).toEqual(["snapshot", "content"])

    runs.failRun(run, { code: "X", message: "cleanup", retryable: false })
  })

  it("hides a run from anyone but its owner", () => {
    const run = runs.startRun("lecture-owned", "owner")

    expect(runs.getRun("lecture-owned", "owner")).toBe(run)
    expect(runs.getRun("lecture-owned", "someone-else")).toBeUndefined()

    runs.failRun(run, { code: "X", message: "cleanup", retryable: false })
  })

  it("ends its subscribers and stops being joinable once finished", () => {
    const run = runs.startRun("lecture-finish", "user-1")
    const watcher = fakeResponse()
    runs.attach(run, watcher.res)

    runs.finishRun(run, { id: "tutorial-1", content: "done" })

    expect(watcher.events()).toEqual(["snapshot", "done"])
    expect(watcher.frames[1].data).toMatchObject({ tutorial: { id: "tutorial-1" } })
    expect(watcher.isEnded()).toBe(true)
    // A finished run must not linger: the next request has to start a fresh generation.
    expect(runs.getRun("lecture-finish", "user-1")).toBeUndefined()
  })

  it("reports failure on the stream and clears the run", () => {
    const run = runs.startRun("lecture-fail", "user-1")
    const watcher = fakeResponse()
    runs.attach(run, watcher.res)

    runs.failRun(run, {
      code: "TUTORIAL_RATE_LIMITED",
      message: "All models failed",
      retryable: true,
    })

    expect(watcher.frames[1]).toMatchObject({
      event: "error",
      data: { code: "TUTORIAL_RATE_LIMITED", retryable: true },
    })
    expect(watcher.isEnded()).toBe(true)
    expect(runs.getRun("lecture-fail", "user-1")).toBeUndefined()
  })

  it("aborts the model stream and clears the run when the student cancels", () => {
    const run = runs.startRun("lecture-cancel", "user-1")
    const watcher = fakeResponse()
    runs.attach(run, watcher.res)

    expect(runs.cancelRun("lecture-cancel", "user-1")).toBe(true)

    expect(watcher.events()).toEqual(["snapshot", "cancelled"])
    expect(run.abort.signal.aborted).toBe(true)
    expect(watcher.isEnded()).toBe(true)
    expect(runs.getRun("lecture-cancel", "user-1")).toBeUndefined()
  })

  it("refuses to cancel a run belonging to someone else, or one already gone", () => {
    runs.startRun("lecture-cancel-guard", "user-1")

    expect(runs.cancelRun("lecture-cancel-guard", "user-2")).toBe(false)
    expect(runs.getRun("lecture-cancel-guard", "user-1")).toBeDefined()

    expect(runs.cancelRun("lecture-cancel-guard", "user-1")).toBe(true)
    expect(runs.cancelRun("lecture-cancel-guard", "user-1")).toBe(false)
  })
})
