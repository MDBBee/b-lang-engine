import type { TaskSnapshot } from "./public-task.js"

export const MAX_CORRECTIONS = 8

export type OpenAnswer = {
  taskId: string
  taskType: string
  key: string
  prompt: string
  answer: string
}

export type ShortAnswerRequest = {
  taskId: string
  itemId: string
  question: string
  acceptedAnswers: string[]
  points: number
  answer: string
}

type Item = Record<string, unknown>

function asText(value: unknown): string {
  if (typeof value === "string") return value.trim()
  if (value && typeof value === "object") {
    const record = value as Record<string, unknown>
    const text = record.text ?? record.transcript
    if (typeof text === "string") return text.trim()
  }
  return ""
}

function bullets(values: unknown): string {
  const list = values as string[] | undefined
  return list && list.length > 0 ? list.map((value) => `- ${value}`).join("\n") : ""
}

function topicTitle(content: Item, value: unknown): { title: string; questions: string } | null {
  const index =
    value && typeof value === "object" ? (value as Record<string, unknown>).topicIndex : undefined
  if (typeof index !== "number") return null
  const topic = (content.topics as Item[] | undefined)?.[index]
  if (!topic) return null
  return { title: topic.title as string, questions: bullets(topic.questions) }
}

export function shortAnswerRequests(
  tasks: TaskSnapshot[],
  answers: Record<string, unknown>,
): ShortAnswerRequest[] {
  const requests: ShortAnswerRequest[] = []

  for (const task of tasks) {
    if (task.taskType !== "short_answer") continue

    const items =
      task.part === "listening"
        ? (task.content.segments as Item[]).flatMap((segment) => segment.items as Item[])
        : ((task.content.items as Item[]) ?? [])

    for (const item of items) {
      const itemId = item.id as string
      const answer = asText(answers[itemId])
      if (!answer) continue

      requests.push({
        taskId: task.id,
        itemId,
        question: item.question as string,
        acceptedAnswers: item.acceptedAnswers as string[],
        points: item.points as number,
        answer,
      })
    }
  }

  return requests
}

export function openAnswers(
  tasks: TaskSnapshot[],
  answers: Record<string, unknown>,
): { answered: OpenAnswer[]; empty: string[] } {
  const answered: OpenAnswer[] = []
  const empty: string[] = []

  for (const task of tasks) {
    if (task.part !== "writing" && task.part !== "speaking") continue

    if (task.taskType === "dialogue") {
      const turns = (task.content.turns as Item[]) ?? []
      const parts: string[] = []
      for (let index = 0; index < turns.length; index += 1) {
        const text = asText(answers[`${task.id}:${index}`])
        if (text) parts.push(`${turns[index]!.instruction as string}\n${text}`)
      }

      if (parts.length === 0) {
        empty.push(task.id)
        continue
      }

      answered.push({
        taskId: task.id,
        taskType: task.taskType,
        key: task.id,
        prompt: [
          task.content.scene as string,
          `The learner is talking to ${task.content.partner as string}, who says:`,
          turns.map((turn) => `- ${turn.partnerLine as string}`).join("\n"),
        ].join("\n"),
        answer: parts.join("\n\n"),
      })
      continue
    }

    const value = answers[task.id]
    const text = asText(value)
    if (!text) {
      empty.push(task.id)
      continue
    }

    const chosen = topicTitle(task.content, value)
    const lines: string[] = []

    if (chosen) {
      lines.push(`The learner chose the topic "${chosen.title}".`)
      if (chosen.questions) lines.push("Guiding questions:", chosen.questions)
    } else {
      lines.push(
        (task.content.prompt as string | undefined) ??
          (task.content.topic as string | undefined) ??
          task.title,
      )
      const points = bullets(task.content.points)
      if (points) lines.push("The answer had to cover:", points)
      const questions = bullets(task.content.questions)
      if (questions) lines.push("Guiding questions:", questions)
    }

    const minWords = task.content.minWords as number | undefined
    if (minWords) lines.push(`Minimum length: ${minWords} words.`)

    answered.push({
      taskId: task.id,
      taskType: task.taskType,
      key: task.id,
      prompt: lines.join("\n"),
      answer: text,
    })
  }

  return { answered, empty }
}

export function clampPoints(awarded: number, max: number): number {
  if (!Number.isFinite(awarded)) return 0
  return Math.max(0, Math.min(max, Math.round(awarded)))
}

export function emptyTaskFeedback(taskId: string, estimatedLevel: string) {
  return {
    taskId,
    estimatedLevel,
    taskCompletion: "You did not answer this task.",
    vocabulary: "Nothing to assess.",
    grammar: "Nothing to assess.",
    coherence: "Nothing to assess.",
    strengths: [],
    corrections: [],
    improvedVersion: "",
  }
}

export type ClosedItemResult = {
  taskId: string
  itemId: string
  answered: boolean
  correct: boolean
}

export type ClosedScore = {
  total: number
  correct: number
  percentage: number
  items: ClosedItemResult[]
}

function itemsOf(task: TaskSnapshot): Item[] {
  if (task.part === "listening") {
    return (task.content.segments as Item[]).flatMap((segment) => segment.items as Item[])
  }
  return (task.content.items as Item[] | undefined) ?? []
}

export function scoreClosedItems(
  tasks: TaskSnapshot[],
  answers: Record<string, unknown>,
): ClosedScore {
  const items: ClosedItemResult[] = []

  for (const task of tasks) {
    if (task.taskType !== "true_false" && task.taskType !== "multiple_choice") continue

    for (const item of itemsOf(task)) {
      const itemId = item.id as string
      const given = answers[itemId]
      const expected = task.taskType === "true_false" ? item.answer : item.answerIndex

      items.push({
        taskId: task.id,
        itemId,
        answered: given !== undefined && given !== null,
        correct: given === expected,
      })
    }
  }

  const correct = items.filter((item) => item.correct).length
  return {
    total: items.length,
    correct,
    percentage: items.length === 0 ? 0 : Math.round((correct / items.length) * 100),
    items,
  }
}
