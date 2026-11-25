import { describe, expect, it } from "vitest"
import type { Response } from "express"
import * as runs from "./generation-runs.js"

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

describe("test generation runs", () => {
  it("opens an attachment with a snapshot of the run so far", () => {
    const run = runs.startRun("user-snapshot", 10)
    runs.setStage(run, "generating", "model-a")
    runs.setDone(run, 3)

    const late = fakeResponse()
    runs.attach(run, late.res)

    expect(late.events()).toEqual(["snapshot"])
    expect(late.frames[0].data).toMatchObject({
      stage: "generating",
      model: "model-a",
      done: 3,
      total: 10,
    })
    runs.cancelRun("user-snapshot")
  })

  it("reports each new question count as progress", () => {
    const run = runs.startRun("user-progress", 5)
    const client = fakeResponse()
    runs.attach(run, client.res)

    runs.setDone(run, 1)
    runs.setDone(run, 2)

    expect(client.events()).toEqual(["snapshot", "progress", "progress"])
    expect(client.frames[2].data).toMatchObject({ done: 2, total: 5 })
    runs.cancelRun("user-progress")
  })

  it("stays quiet when the count has not moved", () => {
    const run = runs.startRun("user-quiet", 5)
    const client = fakeResponse()
    runs.attach(run, client.res)

    runs.setDone(run, 1)
    runs.setDone(run, 1)

    expect(client.events()).toEqual(["snapshot", "progress"])
    runs.cancelRun("user-quiet")
  })

  it("lets a retry move the count back down", () => {
    const run = runs.startRun("user-retry", 5)
    const client = fakeResponse()
    runs.attach(run, client.res)

    runs.setDone(run, 4)
    runs.setDone(run, 0)

    expect(client.frames.at(-1)?.data).toMatchObject({ done: 0 })
    runs.cancelRun("user-retry")
  })

  it("ends the stream with the saved test on done", () => {
    const run = runs.startRun("user-done", 5)
    const client = fakeResponse()
    runs.attach(run, client.res)

    runs.finishRun(run, { test: { id: "test-1" } })

    expect(client.events()).toEqual(["snapshot", "done"])
    expect(client.frames[1].data).toMatchObject({ test: { id: "test-1" } })
    expect(client.isEnded()).toBe(true)
    expect(runs.getRun("user-done")).toBeUndefined()
  })

  it("aborts the model call and tells the client when cancelled", () => {
    const run = runs.startRun("user-cancel", 5)
    const client = fakeResponse()
    runs.attach(run, client.res)

    expect(runs.cancelRun("user-cancel")).toBe(true)

    expect(run.abort.signal.aborted).toBe(true)
    expect(client.events()).toEqual(["snapshot", "cancelled"])
    expect(client.isEnded()).toBe(true)
    expect(runs.cancelRun("user-cancel")).toBe(false)
  })

  it("aborts a previous run when the same student starts another", () => {
    const first = runs.startRun("user-restart", 5)
    const second = runs.startRun("user-restart", 10)

    expect(first.abort.signal.aborted).toBe(true)
    expect(second.abort.signal.aborted).toBe(false)
    expect(runs.getRun("user-restart")).toBe(second)
    runs.cancelRun("user-restart")
  })

  it("keeps one student's run invisible to another", () => {
    const run = runs.startRun("user-a", 5)
    expect(runs.getRun("user-b")).toBeUndefined()
    expect(runs.cancelRun("user-b")).toBe(false)
    expect(runs.getRun("user-a")).toBe(run)
    runs.cancelRun("user-a")
  })

  it("drops a subscriber whose browser went away", () => {
    const run = runs.startRun("user-gone", 5)
    const client = fakeResponse()
    runs.attach(run, client.res)

    client.disconnect()
    runs.setDone(run, 1)

    expect(client.events()).toEqual(["snapshot"])
    runs.cancelRun("user-gone")
  })

  it("reports a failure as an error event and forgets the run", () => {
    const run = runs.startRun("user-fail", 5)
    const client = fakeResponse()
    runs.attach(run, client.res)

    runs.failRun(run, { code: "TEST_PARSE_FAILED", message: "Could not read the questions." })

    expect(client.events()).toEqual(["snapshot", "error"])
    expect(client.frames[1].data).toMatchObject({ code: "TEST_PARSE_FAILED" })
    expect(runs.getRun("user-fail")).toBeUndefined()
  })
})
