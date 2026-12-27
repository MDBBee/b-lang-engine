import type { TaskSnapshot } from "./public-task.js"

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

type Item = Record<string, unknown>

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
