export type QuestionHistory = Map<string, boolean>

export function splitByHistory<T>(
  pool: T[],
  idOf: (item: T) => string,
  history: QuestionHistory,
): { fresh: T[]; unfinished: T[]; finished: T[] } {
  return {
    fresh: pool.filter((item) => !history.has(idOf(item))),
    unfinished: pool.filter((item) => history.get(idOf(item)) === false),
    finished: pool.filter((item) => history.get(idOf(item)) === true),
  }
}

export function repeatMessage(
  { requested, fresh, unfinished }: { requested: number; fresh: number; unfinished: number },
  noun: "question" | "task",
): string {
  const lead =
    fresh === 0
      ? `You have already had every ${noun} in the bank that fits this exam, so there are no new ones left.`
      : `Only ${fresh} of the ${requested} ${noun}s would be new. You have had the rest in earlier rounds.`
  if (unfinished === 0) return lead
  const left = unfinished === 1 ? `1 earlier ${noun} was` : `${unfinished} earlier ${noun}s were`
  return `${lead} ${left} never fully answered, so a repeat starts there.`
}
