import { EventEmitter } from "node:events"
import type { Response } from "express"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { keepAlive } from "./keep-alive.js"

function fakeResponse() {
  return Object.assign(new EventEmitter(), { writableEnded: false, write: vi.fn() })
}

describe("keepAlive", () => {
  beforeEach(() => void vi.useFakeTimers())
  afterEach(() => void vi.useRealTimers())

  it("writes a comment frame while the stream is open and stops on close", () => {
    const res = fakeResponse()
    keepAlive(res as unknown as Response)

    vi.advanceTimersByTime(50_000)
    expect(res.write.mock.calls).toEqual([[": keep-alive\n\n"], [": keep-alive\n\n"]])

    res.emit("close")
    vi.advanceTimersByTime(50_000)
    expect(res.write).toHaveBeenCalledTimes(2)
  })

  it("never writes after the stream has ended", () => {
    const res = fakeResponse()
    keepAlive(res as unknown as Response)
    res.writableEnded = true

    vi.advanceTimersByTime(25_000)
    expect(res.write).not.toHaveBeenCalled()
  })
})
