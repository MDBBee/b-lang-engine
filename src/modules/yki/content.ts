import { randomUUID } from "node:crypto"
import { z } from "zod"
import { YkiError } from "./errors.js"
import { taskTypesFor, type YkiLevel, type YkiPart, type YkiTaskType } from "./blueprint.js"

export const LEVEL_LENGTHS: Record<
  YkiLevel,
  { passageWords: [number, number]; messageMinWords: number; opinionMinWords: number }
> = {
  basic: { passageWords: [20, 90], messageMinWords: 20, opinionMinWords: 35 },
  intermediate: { passageWords: [40, 180], messageMinWords: 40, opinionMinWords: 70 },
  advanced: { passageWords: [120, 400], messageMinWords: 80, opinionMinWords: 150 },
}

export const MONOLOGUE_PREP_SECONDS = 60
export const MONOLOGUE_SPEAK_SECONDS = 90
export const OPINION_TALK_PREP_SECONDS = 120
export const OPINION_TALK_SPEAK_SECONDS = 120

const text = z.string().min(1)

const loose = z.string()

const modelTrueFalse = z.object({ statement: loose, answer: z.boolean() })
const modelMultipleChoice = z.object({
  question: loose,
  options: z.array(loose),
  answerIndex: z.number().int(),
})
const modelShortAnswer = z.object({
  question: loose,
  acceptedAnswers: z.array(loose),
  points: z.number().int(),
})

const storedTrueFalse = z.object({
  id: z.uuid(),
  statement: text,
  answer: z.boolean(),
})
const storedMultipleChoice = z.object({
  id: z.uuid(),
  question: text,
  options: z.array(text).length(3),
  answerIndex: z.number().int().min(0).max(2),
})
const storedShortAnswer = z.object({
  id: z.uuid(),
  question: text,
  acceptedAnswers: z.array(text).min(1),
  points: z.number().int().min(1).max(2),
})

export type StoredItem =
  | z.infer<typeof storedTrueFalse>
  | z.infer<typeof storedMultipleChoice>
  | z.infer<typeof storedShortAnswer>

const ITEM_SCHEMAS = {
  true_false: { model: modelTrueFalse, stored: storedTrueFalse },
  multiple_choice: { model: modelMultipleChoice, stored: storedMultipleChoice },
  short_answer: { model: modelShortAnswer, stored: storedShortAnswer },
} as const

type ItemTaskType = keyof typeof ITEM_SCHEMAS

export const READING_ITEM_COUNTS: Record<ItemTaskType, [number, number]> = {
  true_false: [5, 6],
  multiple_choice: [4, 5],
  short_answer: [2, 4],
}

export const LISTENING_ITEM_COUNTS: Record<ItemTaskType, [number, number]> = {
  true_false: [1, 3],
  multiple_choice: [1, 2],
  short_answer: [1, 2],
}

function isItemTaskType(taskType: YkiTaskType): taskType is ItemTaskType {
  return taskType in ITEM_SCHEMAS
}

export function itemCountsFor(part: YkiPart, taskType: YkiTaskType): [number, number] | undefined {
  if (!isItemTaskType(taskType)) return undefined
  if (part === "reading") return READING_ITEM_COUNTS[taskType]
  if (part === "listening") return LISTENING_ITEM_COUNTS[taskType]
  return undefined
}

function countWords(value: string): number {
  return value.trim().split(/\s+/).filter(Boolean).length
}

const partnerName = z
  .string()
  .regex(/^\p{Lu}\p{Ll}+$/u, "The partner must be one capitalised name.")

function readingModelSchema(taskType: ItemTaskType) {
  return z.object({
    passage: loose,
    items: z.array(ITEM_SCHEMAS[taskType].model),
  })
}

function readingStoredSchema(level: YkiLevel, taskType: ItemTaskType) {
  const [min, max] = READING_ITEM_COUNTS[taskType]
  const [shortest, longest] = LEVEL_LENGTHS[level].passageWords
  return z.object({
    passage: text.refine(
      (value) => countWords(value) >= shortest && countWords(value) <= longest,
      `A reading passage must be ${shortest} to ${longest} words.`,
    ),
    items: z.array(ITEM_SCHEMAS[taskType].stored).min(min).max(max),
  })
}

function listeningModelSchema(taskType: ItemTaskType) {
  return z.object({
    situation: loose,
    segments: z.array(
      z.object({
        passage: loose,
        answerSeconds: z.number().int(),
        items: z.array(ITEM_SCHEMAS[taskType].model),
      }),
    ),
  })
}

function listeningStoredSchema(taskType: ItemTaskType) {
  const [min, max] = LISTENING_ITEM_COUNTS[taskType]
  return z.object({
    situation: text,
    segments: z
      .array(
        z.object({
          passage: text,
          answerSeconds: z.number().int().min(10).max(40),
          items: z.array(ITEM_SCHEMAS[taskType].stored).min(min).max(max),
        }),
      )
      .min(1)
      .max(3),
  })
}

const modelMessage = z.object({ prompt: loose, points: z.array(loose) })

const storedMessage = z.object({
  prompt: text,
  points: z.array(text).min(4).max(5),
  minWords: z.number().int().positive(),
})

const modelOpinionText = z.object({
  topics: z.array(z.object({ title: loose, questions: z.array(loose) })),
})

const storedOpinionText = z.object({
  topics: z.array(z.object({ title: text, questions: z.array(text).min(3).max(4) })).length(2),
  minWords: z.number().int().positive(),
})

const modelMonologue = z.object({ topic: loose, questions: z.array(loose) })

const storedMonologue = z.object({
  topic: text,
  questions: z.array(text).length(5),
  prepSeconds: z.literal(MONOLOGUE_PREP_SECONDS),
  speakSeconds: z.literal(MONOLOGUE_SPEAK_SECONDS),
})

const modelDialogue = z.object({
  title: loose,
  scene: loose,
  partner: loose,
  turns: z.array(
    z.object({ partnerLine: loose, instruction: loose, speakSeconds: z.number().int() }),
  ),
  closingLine: loose,
})

const storedDialogue = z.object({
  title: text,
  scene: text,
  partner: partnerName,
  turns: z
    .array(
      z.object({
        partnerLine: text,
        instruction: text,
        speakSeconds: z.number().int().min(10).max(25),
      }),
    )
    .length(6),
  closingLine: text,
})

const modelSituation = z.object({ prompt: loose, speakSeconds: z.number().int() })

const storedSituation = z.object({
  prompt: text,
  speakSeconds: z.number().int().min(20).max(30),
})

const modelOpinionTalk = z.object({
  topics: z.array(z.object({ title: loose, questions: z.array(loose) })),
})

const storedOpinionTalk = z.object({
  topics: z.array(z.object({ title: text, questions: z.array(text).min(5).max(7) })).length(2),
  prepSeconds: z.literal(OPINION_TALK_PREP_SECONDS),
  speakSeconds: z.literal(OPINION_TALK_SPEAK_SECONDS),
})

const SIMPLE_SCHEMAS = {
  informal_message: { model: modelMessage, stored: storedMessage },
  formal_message: { model: modelMessage, stored: storedMessage },
  opinion_text: { model: modelOpinionText, stored: storedOpinionText },
  monologue: { model: modelMonologue, stored: storedMonologue },
  dialogue: { model: modelDialogue, stored: storedDialogue },
  situation: { model: modelSituation, stored: storedSituation },
  opinion_talk: { model: modelOpinionTalk, stored: storedOpinionTalk },
} as const

type SimpleTaskType = keyof typeof SIMPLE_SCHEMAS

function refusePair(part: YkiPart, taskType: YkiTaskType): never {
  throw new YkiError(`A ${part} task cannot be of type ${taskType}.`, "YKI_TASK_TYPE_INVALID", 400)
}

export function modelSchemaFor(part: YkiPart, taskType: YkiTaskType) {
  if (!taskTypesFor(part).includes(taskType)) refusePair(part, taskType)

  if (part === "reading") {
    if (!isItemTaskType(taskType)) refusePair(part, taskType)
    return readingModelSchema(taskType)
  }

  if (part === "listening") {
    if (!isItemTaskType(taskType)) refusePair(part, taskType)
    return listeningModelSchema(taskType)
  }

  const simple = SIMPLE_SCHEMAS[taskType as SimpleTaskType]
  if (!simple) refusePair(part, taskType)
  return simple.model
}

export function contentSchemaFor(level: YkiLevel, part: YkiPart, taskType: YkiTaskType) {
  if (!taskTypesFor(part).includes(taskType)) refusePair(part, taskType)

  if (part === "reading") {
    if (!isItemTaskType(taskType)) refusePair(part, taskType)
    return readingStoredSchema(level, taskType)
  }

  if (part === "listening") {
    if (!isItemTaskType(taskType)) refusePair(part, taskType)
    return listeningStoredSchema(taskType)
  }

  const simple = SIMPLE_SCHEMAS[taskType as SimpleTaskType]
  if (!simple) refusePair(part, taskType)
  return simple.stored
}

function withIds(items: unknown[]): unknown[] {
  return items.map((item) => ({ id: randomUUID(), ...(item as object) }))
}

export function finishContent(
  level: YkiLevel,
  part: YkiPart,
  taskType: YkiTaskType,
  output: unknown,
): unknown {
  const value = output as Record<string, unknown>

  if (part === "reading") {
    return { ...value, items: withIds(value.items as unknown[]) }
  }

  if (part === "listening") {
    return {
      ...value,
      segments: (value.segments as Record<string, unknown>[]).map((segment) => ({
        ...segment,
        items: withIds(segment.items as unknown[]),
      })),
    }
  }

  switch (taskType) {
    case "informal_message":
    case "formal_message":
      return { ...value, minWords: LEVEL_LENGTHS[level].messageMinWords }
    case "opinion_text":
      return { ...value, minWords: LEVEL_LENGTHS[level].opinionMinWords }
    case "monologue":
      return {
        ...value,
        prepSeconds: MONOLOGUE_PREP_SECONDS,
        speakSeconds: MONOLOGUE_SPEAK_SECONDS,
      }
    case "opinion_talk":
      return {
        ...value,
        prepSeconds: OPINION_TALK_PREP_SECONDS,
        speakSeconds: OPINION_TALK_SPEAK_SECONDS,
      }
    case "dialogue":
    case "situation":
      return value
    default:
      return refusePair(part, taskType)
  }
}
