import { beforeEach, describe, expect, it, vi } from "vitest"

const state = vi.hoisted(() => ({
  nextId: 0,
  updates: [] as Record<string, unknown>[],
}))

vi.mock("../database/index.js", () => ({
  db: {
    insert: () => ({
      values: () => ({ returning: async () => [{ id: `job-${++state.nextId}` }] }),
    }),
    update: () => ({
      set: (patch: Record<string, unknown>) => ({
        where: async () => {
          state.updates.push(patch)
        },
      }),
    }),
  },
}))

const { cancelJob, enqueueJob, setLaneConcurrency } = await import("./queue.js")

const input = { userId: "u", type: "lecture-extract", label: "Test job" } as const

const statuses = () => state.updates.map((update) => update.status)

beforeEach(() => {
  state.updates = []
  setLaneConcurrency("ocr", 1)
})

describe("enqueueJob", () => {
  it("records a finished job with its result", async () => {
    await enqueueJob(input, async () => ({ pages: 3 }))

    await vi.waitFor(() => expect(statuses()).toEqual(["running", "done"]))
    expect(state.updates.at(-1)).toMatchObject({ result: { pages: 3 } })
  })

  it("records a job that throws as failed, with the reason", async () => {
    await enqueueJob(input, async () => {
      throw new Error("model unavailable")
    })

    await vi.waitFor(() => expect(statuses()).toEqual(["running", "failed"]))
    expect(state.updates.at(-1)).toMatchObject({ error: "model unavailable" })
  })

  it("records a job stopped while running as cancelled, not failed", async () => {
    const work = vi.fn(
      ({ signal }: { signal: AbortSignal }) =>
        new Promise((_, reject) =>
          signal.addEventListener("abort", () => reject(new Error("aborted"))),
        ),
    )
    const { id } = await enqueueJob(input, work)
    await vi.waitFor(() => expect(work).toHaveBeenCalled())

    expect(cancelJob(id)).toBe(true)

    await vi.waitFor(() => expect(statuses()).toEqual(["running", "cancelled"]))
    expect(state.updates.at(-1)).toMatchObject({ error: null })
  })

  it("never starts a job cancelled while it was waiting", async () => {
    let finishFirst = () => {}
    const first = new Promise<void>((resolve) => (finishFirst = resolve))
    await enqueueJob(input, () => first)
    const work = vi.fn(async () => {})
    const { id } = await enqueueJob(input, work)

    cancelJob(id)
    finishFirst()

    await vi.waitFor(() => expect(statuses()).toEqual(["running", "done", "cancelled"]))
    expect(work).not.toHaveBeenCalled()
  })
})
