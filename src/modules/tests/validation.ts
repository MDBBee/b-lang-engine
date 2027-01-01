import { z } from "zod"

export const TEST_DIFFICULTIES = ["normal", "hard"] as const

export const MIXED_SKILLS = ["reading", "writing", "listening", "speaking", "spelling"] as const
export type MixedSkill = (typeof MIXED_SKILLS)[number]

export const SUBTESTS = [...MIXED_SKILLS, "listening-speaking", "comprehension"] as const
export type Subtest = (typeof SUBTESTS)[number]

export const TEST_SKILLS = [...SUBTESTS, "all"] as const
export type TestSkill = (typeof TEST_SKILLS)[number]

export function normaliseSkills(skills: readonly string[]): Subtest[] {
  return SUBTESTS.filter((skill) => skills.includes(skill))
}

export function sessionSubtestFor(skills: readonly Subtest[]): TestSkill {
  return skills.length === 1 ? (skills[0] as Subtest) : "all"
}

export function isHeardSkill(skill: string | null | undefined): boolean {
  return skill === "listening" || skill === "listening-speaking" || isComprehensionSkill(skill)
}

export function isComprehensionSkill(skill: string | null | undefined): boolean {
  return skill === "comprehension"
}

export function comprehensionParagraphs(passage: string | null | undefined): string[] {
  return (passage ?? "")
    .split(/\n\s*\n/)
    .map((paragraph) => paragraph.trim())
    .filter(Boolean)
}

export function isSpokenSkill(skill: string | null | undefined): boolean {
  return skill === "speaking" || skill === "listening-speaking" || isComprehensionSkill(skill)
}

export const TEST_SOURCES = ["lecture", "scenario"] as const

export const MAX_TEST_SCENARIO_LENGTH = 2000

export const createTestSchema = z
  .object({
    source: z.enum(TEST_SOURCES).default("lecture"),
    lectureId: z.uuid("Invalid lecture ID").optional(),
    scenarioDescription: z.string().trim().max(MAX_TEST_SCENARIO_LENGTH).optional(),
    skills: z
      .array(z.enum(SUBTESTS, { message: `Invalid skill. Must be one of: ${SUBTESTS.join(", ")}` }))
      .min(1, "Choose at least one skill.")
      .transform(normaliseSkills),
    difficulty: z
      .enum(TEST_DIFFICULTIES, { message: "Invalid difficulty. Must be one of: normal, hard" })
      .default("normal"),
    questionCount: z.number().int().min(1).max(21).default(7),
    nameSuffix: z.string().trim().max(80).optional(),
  })
  .superRefine((input, ctx) => {
    if (input.questionCount < input.skills.length) {
      ctx.addIssue({
        code: "custom",
        path: ["skills"],
        message: `${input.questionCount} questions cannot cover ${input.skills.length} skills. Pick fewer skills or more questions.`,
      })
    }
    if (input.source === "scenario") {
      if (!input.scenarioDescription) {
        ctx.addIssue({
          code: "custom",
          path: ["scenarioDescription"],
          message: "Describe the situation you want to be tested on.",
        })
      }
      return
    }
    if (!input.lectureId) {
      ctx.addIssue({
        code: "custom",
        path: ["lectureId"],
        message: "Choose a lecture for this test.",
      })
    }
  })

export type CreateTestInput = z.infer<typeof createTestSchema>

const MAX_ANSWER_CHARS = 5000

export const saveAnswersSchema = z.object({
  answers: z
    .array(
      z.union([
        z.object({
          questionId: z.uuid("Invalid question ID"),
          answer: z
            .string()
            .min(1, "Answer cannot be empty")
            .max(MAX_ANSWER_CHARS, `An answer can be up to ${MAX_ANSWER_CHARS} characters.`),
        }),
        z.object({
          questionId: z.uuid("Invalid question ID"),
          skipped: z.boolean(),
        }),
      ]),
    )
    .min(1, "At least one answer or skip is required")
    .max(100),
})

export const questionAudioSchema = z.object({
  paragraph: z.int().min(0).max(19).optional(),
})

export const historyQuerySchema = z.object({
  lectureId: z.uuid("Invalid lecture ID").optional(),
})

export const updateTestQuestionSchema = z
  .object({
    question: z.string().min(1, "Question cannot be empty").max(2000).optional(),
    passage: z.string().max(10000).nullable().optional(),
    situation: z.string().max(300).nullable().optional(),
    options: z
      .array(z.string().min(1).max(700))
      .min(2, "A question needs at least two options")
      .max(6)
      .optional(),
    correctAnswer: z.string().min(1, "Correct answer cannot be empty").max(2000).optional(),
  })
  .refine((changes) => Object.keys(changes).length > 0, {
    message: "Provide at least one field to change",
  })

export type UpdateTestQuestionInput = z.infer<typeof updateTestQuestionSchema>
