import { z } from "zod"
import { taskTypesFor, YKI_LEVELS, YKI_PARTS, YKI_TASK_TYPES } from "./blueprint.js"

export const generateYkiSchema = z
  .object({
    level: z.enum(YKI_LEVELS),
    part: z.enum(YKI_PARTS),
    taskType: z.union([z.enum(YKI_TASK_TYPES), z.literal("all")]),
    cefr: z.string().min(2).max(2),
    count: z.number().int().min(1).max(20),
    model: z.string().min(1),
  })
  .refine((input) => input.taskType !== "all" || input.count <= 3, {
    message: "A full blueprint run is limited to 3 sets.",
    path: ["count"],
  })
  .refine(
    (input) => input.taskType === "all" || taskTypesFor(input.part).includes(input.taskType),
    { message: "That task type does not belong to that exam part.", path: ["taskType"] },
  )

export type GenerateYkiInput = z.infer<typeof generateYkiSchema>

export const bankQuerySchema = z.object({
  level: z.enum(YKI_LEVELS).optional(),
  part: z.enum(YKI_PARTS).optional(),
  taskType: z.enum(YKI_TASK_TYPES).optional(),
  newOnly: z
    .union([z.literal("true"), z.literal("false")])
    .optional()
    .transform((value) => value === "true"),
  page: z.coerce.number().int().min(1).default(1),
})

export type BankQuery = z.infer<typeof bankQuerySchema>

export const bankSummaryQuerySchema = z.object({
  level: z.enum(YKI_LEVELS),
})

export const updateTaskSchema = z.object({
  title: z.string().min(1).max(200).optional(),
  cefr: z.string().min(2).max(2).optional(),
  topic: z.string().min(1).max(80).optional(),
  content: z.unknown().optional(),
})

export type UpdateTaskInput = z.infer<typeof updateTaskSchema>

const MAX_ANSWER_CHARS = 5000

const answerValue = z.union([
  z.boolean(),
  z.number().int().min(0).max(2),
  z.string().max(MAX_ANSWER_CHARS),
  z.object({
    topicIndex: z.number().int().min(0).max(1).optional(),
    text: z.string().max(MAX_ANSWER_CHARS),
  }),
  z.object({
    topicIndex: z.number().int().min(0).max(1).optional(),
    transcript: z.string().max(MAX_ANSWER_CHARS),
  }),
])

export const saveAnswersSchema = z.object({
  answers: z.record(z.string().min(1), answerValue),
})

export const startAttemptSchema = z.object({
  level: z.enum(YKI_LEVELS),
  part: z.enum(YKI_PARTS),
})

export const overviewQuerySchema = z.object({
  level: z.enum(YKI_LEVELS).default("intermediate"),
})

export const audioParamsSchema = z.object({
  index: z.coerce.number().int().min(0).max(50),
})
