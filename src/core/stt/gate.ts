import PQueue from "p-queue"

export const STT_SLOTS_DEFAULT = 2

const queue = new PQueue({ concurrency: STT_SLOTS_DEFAULT })

export function withSttSlot<T>(work: () => Promise<T>): Promise<T> {
  return queue.add(work)
}

export function setSttSlots(value: number | null): void {
  queue.concurrency = value ?? STT_SLOTS_DEFAULT
}

export function sttGateState(): { limit: number; active: number; waiting: number } {
  return { limit: queue.concurrency, active: queue.pending, waiting: queue.size }
}
