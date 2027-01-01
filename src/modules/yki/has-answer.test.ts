import { expect, it, vi } from "vitest"

vi.mock("../../core/database/index.js", () => ({ db: {} }))

const { hasAnswer } = await import("./attempts.service.js")

it("counts false and the first option as answers, and blank text as none", () => {
  expect([false, 0, "a", { text: "hei" }, { transcript: "hei" }].map(hasAnswer)).not.toContain(
    false,
  )
  expect([undefined, null, " ", { text: "" }, { transcript: " " }].map(hasAnswer)).not.toContain(
    true,
  )
})
