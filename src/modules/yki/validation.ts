import { z } from "zod"
import { YKI_LEVELS, YKI_PARTS, YKI_TASK_TYPES } from "./blueprint.js"

export const generateYkiSchema = z.object({
  level: z.enum(YKI_LEVELS),
  model: z.string().min(1),
  exams: z.number().int().min(1).default(1),
  completeSet: z.boolean().default(false),
})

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

export const recordAudioSchema = z.object({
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

export const startExamSchema = z.object({
  level: z.enum(YKI_LEVELS),
  allowRepeats: z.boolean().default(false),
})

export const audioParamsSchema = z.object({
  index: z.coerce.number().int().min(0).max(50),
})
