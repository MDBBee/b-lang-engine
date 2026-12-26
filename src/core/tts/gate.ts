import { voiceSlots } from "../runtime-tuning.js"

let active = 0

const waiting: (() => void)[] = []

export async function withVoiceSlot<T>(work: () => Promise<T>): Promise<T> {
  if (active >= voiceSlots()) {
    await new Promise<void>((resolve) => waiting.push(resolve))
  } else {
    active += 1
  }

  try {
    return await work()
  } finally {
    const next = waiting.shift()
    if (next) next()
    else active -= 1
  }
}

export function voiceGateState(): { active: number; waiting: number } {
  return { active, waiting: waiting.length }
}
