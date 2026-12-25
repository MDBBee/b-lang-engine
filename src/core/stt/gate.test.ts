import { describe, expect, it, afterEach } from "vitest"
import { setSttSlots, sttGateState, withSttSlot, STT_SLOTS_DEFAULT } from "./gate.js"

/** A promise with its resolver, so a test decides when a fake transcription finishes. */
function deferred() {
  let release!: () => void
  const done = new Promise<void>((resolve) => {
    release = resolve
  })
  return { done, release }
}

/** Lets the queue act on whatever just settled. A microtask is not enough for `PQueue`. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 0))

describe("stt gate", () => {
  afterEach(() => setSttSlots(null))

  it("runs the default number at once and makes the rest wait", async () => {
    const [a, b, c] = [deferred(), deferred(), deferred()]
    const all = [withSttSlot(() => a.done), withSttSlot(() => b.done), withSttSlot(() => c.done)]
    await settle()

    expect(STT_SLOTS_DEFAULT).toBe(2)
    expect(sttGateState()).toMatchObject({ limit: 2, active: 2, waiting: 1 })

    a.release()
    b.release()
    c.release()
    await Promise.all(all)
    await settle()
    expect(sttGateState()).toMatchObject({ active: 0, waiting: 0 })
  })

  it("applies a lowered limit to the callers already waiting", async () => {
    const [a, b, c, d] = [deferred(), deferred(), deferred(), deferred()]
    const running = [withSttSlot(() => a.done), withSttSlot(() => b.done)]
    await settle()
    expect(sttGateState().active).toBe(2)

    // The point of the `PQueue`: an admin lowering this under load holds the next decode
    // back rather than waiting for a restart. Work already running is never interrupted.
    const queued = [withSttSlot(() => c.done), withSttSlot(() => d.done)]
    setSttSlots(1)

    a.release()
    b.release()
    await Promise.all(running)
    await settle()
    expect(sttGateState()).toMatchObject({ limit: 1, active: 1, waiting: 1 })

    c.release()
    d.release()
    await Promise.all(queued)
  })

  it("frees the slot when a transcription fails", async () => {
    await expect(withSttSlot(() => Promise.reject(new Error("decode failed")))).rejects.toThrow(
      "decode failed",
    )
    await settle()
    expect(sttGateState()).toMatchObject({ active: 0, waiting: 0 })
  })
})
