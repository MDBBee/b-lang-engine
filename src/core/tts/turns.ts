const TURN = /^[ \t]*(\p{Lu}\p{L}{1,19}):[ \t]*(.*)$/u

export type Turn = {
  speaker: string | null
  text: string
}

export function speakerTurns(passage: string): Turn[] {
  const turns: Turn[] = []

  for (const line of passage.split("\n")) {
    if (!line.trim()) continue
    const match = line.match(TURN)

    if (match) {
      turns.push({ speaker: match[1], text: match[2].trim() })
      continue
    }

    const previous = turns[turns.length - 1]
    if (previous) previous.text = `${previous.text} ${line.trim()}`.trim()
    else turns.push({ speaker: null, text: line.trim() })
  }

  return turns.filter((turn) => turn.text)
}

export function assignVoices(
  turns: Turn[],
  voices: string[],
): Array<Turn & { voice: string | null }> {
  const usable = voices.filter(Boolean)
  if (!usable.length) return turns.map((turn) => ({ ...turn, voice: null }))

  const order: string[] = []
  return turns.map((turn) => {
    if (!turn.speaker) return { ...turn, voice: usable[0] }
    if (!order.includes(turn.speaker)) order.push(turn.speaker)
    return { ...turn, voice: usable[order.indexOf(turn.speaker) % usable.length] }
  })
}
