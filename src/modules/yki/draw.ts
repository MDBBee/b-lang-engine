import { BLUEPRINT, type YkiPart, type YkiTaskType } from "./blueprint.js"

export type DrawCandidate = { id: string; taskType: YkiTaskType }

export type DrawResult<T extends DrawCandidate> = { drawn: T[]; short: YkiTaskType[] }

function shuffled<T>(items: T[], random: () => number): T[] {
  const copy = [...items]
  for (let i = copy.length - 1; i > 0; i -= 1) {
    const j = Math.floor(random() * (i + 1))
    ;[copy[i], copy[j]] = [copy[j]!, copy[i]!]
  }
  return copy
}

export function drawTasks<T extends DrawCandidate>(
  part: YkiPart,
  pool: T[],
  seenIds: Set<string>,
  random: () => number = Math.random,
): DrawResult<T> {
  const drawn: T[] = []
  const short: YkiTaskType[] = []

  for (const entry of BLUEPRINT[part].tasks) {
    const matching = pool.filter((task) => task.taskType === entry.taskType)
    const unseen = shuffled(
      matching.filter((task) => !seenIds.has(task.id)),
      random,
    )
    const seen = shuffled(
      matching.filter((task) => seenIds.has(task.id)),
      random,
    )
    const picked = [...unseen, ...seen].slice(0, entry.count)

    if (picked.length < entry.count) short.push(entry.taskType)
    drawn.push(...picked)
  }

  return { drawn, short }
}
