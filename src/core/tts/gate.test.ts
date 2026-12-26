import { describe, expect, it } from "vitest"
import { voiceGateState, withVoiceSlot } from "./gate.js"

function deferred() {
  let release!: () => void
  const promise = new Promise<void>((resolve) => {
    release = resolve
  })
  return { promise, release }
}

const settle = () => new Promise((resolve) => setImmediate(resolve))

describe("withVoiceSlot", () => {
  it("runs up to the limit at once and makes the rest wait", async () => {
    const held = [deferred(), deferred(), deferred()]
    const runs = held.map((one) => withVoiceSlot(() => one.promise))
    await settle()

    expect(voiceGateState()).toEqual({ active: 2, waiting: 1 })

    held[0].release()
    await settle()
    expect(voiceGateState()).toEqual({ active: 2, waiting: 0 })

    held[1].release()
    held[2].release()
    await Promise.all(runs)
    expect(voiceGateState()).toEqual({ active: 0, waiting: 0 })
  })

  it("releases the slot when the work throws, so a failure cannot retire one", async () => {
    await expect(withVoiceSlot(() => Promise.reject(new Error("voice missing")))).rejects.toThrow(
      "voice missing",
    )
    expect(voiceGateState()).toEqual({ active: 0, waiting: 0 })
  })

  it("returns what the work returned", async () => {
    await expect(withVoiceSlot(async () => "audio")).resolves.toBe("audio")
  })
})
