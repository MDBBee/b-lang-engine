export type TaxiExamProgressStage = "starting" | "generating" | "finalizing";

export type TaxiExamTaskState = "pending" | "generating" | "retrying" | "succeeded" | "failed" | "skipped";

export type TaxiExamTaskStatus = {
  index: number;
  section: string;
  state: TaxiExamTaskState;
};

export type TaxiExamProgressCounts = {
  total: number;
  succeeded: number;
  failed: number;
  skipped: number;
  done: number;
};

/**
 * Counters derived from the task list rather than tracked alongside it, so they
 * cannot drift apart. `done` is every task that has reached a final state.
 */
export function progressCounts(tasks: TaxiExamTaskStatus[]): TaxiExamProgressCounts {
  const succeeded = tasks.filter((task) => task.state === "succeeded").length;
  const failed = tasks.filter((task) => task.state === "failed").length;
  const skipped = tasks.filter((task) => task.state === "skipped").length;
  return { total: tasks.length, succeeded, failed, skipped, done: succeeded + failed + skipped };
}

/**
 * Close out a run: a quota stop or a cancel leaves tasks unstarted or in flight,
 * and those count as skipped so `done` still reaches `total`.
 */
export function markUnfinishedAsSkipped(tasks: TaxiExamTaskStatus[]): number {
  let marked = 0;
  for (const task of tasks) {
    if (task.state === "pending" || task.state === "generating" || task.state === "retrying") {
      task.state = "skipped";
      marked += 1;
    }
  }
  return marked;
}
