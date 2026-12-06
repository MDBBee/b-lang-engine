import { z } from "zod"

export const TEST_DIFFICULTIES = ["normal", "hard"] as const
export const SUBTESTS = ["reading", "writing", "listening", "speaking", "spelling"] as const
export type Subtest = typeof SUBTESTS[number]
export const QUESTION_COUNTS = [5, 10, 15] as const

/**
 * What the student may ask for. "all" is not a skill: it is one test session whose
 * questions are spread across the five, each question tagged with its own skill.
 */
export const TEST_SKILLS = [...SUBTESTS, "all"] as const
export type TestSkill = typeof TEST_SKILLS[number]

export const createTestSchema = z.object({
  lectureId: z.uuid("Invalid lecture ID"),
  // `z.enum`, not `z.literal(...).refine(...)`: the refine was unreachable, because the
  // literal union has already rejected anything outside the list by the time it runs —
  // so its message could never be shown and the `as any` inside it bought nothing. An
  // enum does the same check and *does* use the message.
  subtest: z.enum(TEST_SKILLS, {
    message: "Invalid subtest. Must be one of: reading, writing, listening, speaking, spelling, all",
  }),
  difficulty: z
    .enum(TEST_DIFFICULTIES, { message: "Invalid difficulty. Must be one of: normal, hard" })
    .default("normal"),
  questionCount: z.union([z.literal(5), z.literal(10), z.literal(15)]).default(5),
  /**
   * The student's own words, appended to the lecture's name.
   *
   * Only the addition travels: the engine puts the lecture name in front, so a test is
   * always recognisable as belonging to its lecture and the prefix cannot be spoofed.
   */
  nameSuffix: z.string().trim().max(80).optional(),
})

export const saveAnswersSchema = z.object({
  answers: z.array(z.union([
    z.object({
      questionId: z.uuid("Invalid question ID"),
      answer: z.string().min(1, "Answer cannot be empty"),
    }),
    z.object({
      questionId: z.uuid("Invalid question ID"),
      skipped: z.boolean(),
    }),
  ])).min(1, "At least one answer or skip is required"),
})

export type CreateTestInput = z.infer<typeof createTestSchema>
export type SaveAnswersInput = z.infer<typeof saveAnswersSchema>

export const historyQuerySchema = z.object({
  lectureId: z.uuid("Invalid lecture ID").optional(),
})

export type HistoryQuery = z.infer<typeof historyQuerySchema>

/**
 * Fields of a question in the student's own test that they may correct.
 *
 * `score`, `feedback` and `userAnswer` are deliberately absent: the first two are
 * evaluation output (editable, a student could grade themselves) and the third belongs
 * to `saveAnswersSchema`.
 */
export const updateTestQuestionSchema = z
  .object({
    question: z.string().min(1, "Question cannot be empty").max(2000).optional(),
    passage: z.string().max(10000).nullable().optional(),
    // Editable like the passage: a framing line the leak check cleared, or the model
    // never wrote, is something an admin should be able to put right by hand.
    situation: z.string().max(300).nullable().optional(),
    options: z.array(z.string().min(1).max(700)).min(2, "A question needs at least two options").max(6).optional(),
    correctAnswer: z.string().min(1, "Correct answer cannot be empty").max(2000).optional(),
  })
  .refine((changes) => Object.keys(changes).length > 0, {
    message: "Provide at least one field to change",
  })

export type UpdateTestQuestionInput = z.infer<typeof updateTestQuestionSchema>
