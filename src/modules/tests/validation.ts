import { z } from "zod"

export const YKI_LEVELS = ["A1", "A2", "B1", "B2", "C1", "C2"] as const
export const SUBTESTS = ["reading", "writing", "listening", "speaking", "spelling"] as const
export type Subtest = typeof SUBTESTS[number]
export const QUESTION_COUNTS = [5, 10, 15] as const

export const createTestSchema = z.object({
  lectureId: z.string().uuid("Invalid lecture ID"),
  subtest: z.literal(SUBTESTS).refine((val) => SUBTESTS.includes(val as any), {
    message: "Invalid subtest. Must be one of: reading, writing, listening, speaking, spelling",
  }),
  level: z.literal(YKI_LEVELS).refine((val) => YKI_LEVELS.includes(val as any), {
    message: "Invalid YKI level. Must be one of: A1, A2, B1, B2, C1, C2",
  }).default("A1"),
  questionCount: z.union([z.literal(5), z.literal(10), z.literal(15)]).default(5),
})

export const saveAnswersSchema = z.object({
  answers: z.array(
    z.object({
      questionId: z.string().uuid("Invalid question ID"),
      answer: z.string().min(1, "Answer cannot be empty"),
    })
  ).min(1, "At least one answer is required"),
})

export type CreateTestInput = z.infer<typeof createTestSchema>
export type SaveAnswersInput = z.infer<typeof saveAnswersSchema>

export const historyQuerySchema = z.object({
  lectureId: z.string().uuid("Invalid lecture ID").optional(),
})

export type HistoryQuery = z.infer<typeof historyQuerySchema>
