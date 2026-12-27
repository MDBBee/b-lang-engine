import { YkiError } from "./errors.js"

export const YKI_LEVELS = ["basic", "intermediate", "advanced"] as const

export type YkiLevel = (typeof YKI_LEVELS)[number]

export const ENABLED_LEVELS: readonly YkiLevel[] = ["intermediate"]

export const YKI_PARTS = ["reading", "listening", "writing", "speaking"] as const

export type YkiPart = (typeof YKI_PARTS)[number]

export const YKI_TASK_TYPES = [
  "true_false",
  "multiple_choice",
  "short_answer",
  "informal_message",
  "formal_message",
  "opinion_text",
  "monologue",
  "dialogue",
  "situation",
  "opinion_talk",
] as const

export type YkiTaskType = (typeof YKI_TASK_TYPES)[number]

export const LEVEL_LABELS: Record<YkiLevel, string> = {
  basic: "Basic (YKI 1-2)",
  intermediate: "Intermediate (YKI 3-4)",
  advanced: "Advanced (YKI 5-6)",
}

export const LEVEL_CEFR: Record<YkiLevel, readonly string[]> = {
  basic: ["A1", "A2"],
  intermediate: ["B1", "B2"],
  advanced: ["C1", "C2"],
}

export const PART_LABELS: Record<YkiPart, string> = {
  reading: "Reading",
  listening: "Listening",
  writing: "Writing",
  speaking: "Speaking",
}

export const TASK_TYPE_LABELS: Record<YkiTaskType, string> = {
  true_false: "True or false",
  multiple_choice: "Multiple choice",
  short_answer: "Short answer",
  informal_message: "Informal message",
  formal_message: "Formal message",
  opinion_text: "Opinion text",
  monologue: "Monologue",
  dialogue: "Dialogue",
  situation: "Situation",
  opinion_talk: "Opinion talk",
}

export type BlueprintEntry = { taskType: YkiTaskType; count: number }

export type PartBlueprint = {
  part: YkiPart
  minutes: number | null
  tasks: readonly BlueprintEntry[]
}

export const BLUEPRINT: Record<YkiPart, PartBlueprint> = {
  reading: {
    part: "reading",
    minutes: 60,
    tasks: [
      { taskType: "true_false", count: 2 },
      { taskType: "multiple_choice", count: 3 },
      { taskType: "short_answer", count: 3 },
    ],
  },
  listening: {
    part: "listening",
    minutes: 45,
    tasks: [
      { taskType: "true_false", count: 2 },
      { taskType: "multiple_choice", count: 3 },
      { taskType: "short_answer", count: 3 },
    ],
  },
  writing: {
    part: "writing",
    minutes: 60,
    tasks: [
      { taskType: "informal_message", count: 1 },
      { taskType: "formal_message", count: 1 },
      { taskType: "opinion_text", count: 1 },
    ],
  },
  speaking: {
    part: "speaking",
    minutes: null,
    tasks: [
      { taskType: "monologue", count: 1 },
      { taskType: "dialogue", count: 2 },
      { taskType: "situation", count: 5 },
      { taskType: "opinion_talk", count: 1 },
    ],
  },
}

export function taskTypesFor(part: YkiPart): YkiTaskType[] {
  return BLUEPRINT[part].tasks.map((entry) => entry.taskType)
}

export function tasksPerAttempt(part: YkiPart): number {
  return BLUEPRINT[part].tasks.reduce((sum, entry) => sum + entry.count, 0)
}

export function isEnabledLevel(level: string): level is YkiLevel {
  return (ENABLED_LEVELS as readonly string[]).includes(level)
}

export function assertLevelEnabled(level: string): YkiLevel {
  if (!isEnabledLevel(level)) {
    throw new YkiError(`The ${level} level is not available yet.`, "YKI_LEVEL_UNAVAILABLE", 409)
  }
  return level
}

export function cefrBelongsToLevel(level: YkiLevel, cefr: string): boolean {
  return LEVEL_CEFR[level].includes(cefr)
}

export function needsAudio(part: YkiPart, taskType: YkiTaskType): boolean {
  return part === "listening" || taskType === "dialogue"
}
