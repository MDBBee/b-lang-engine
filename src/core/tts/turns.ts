/**
 * Splitting a listening passage into speaker turns, so a dialogue can be read by more
 * than one voice.
 *
 * The speaker labels in a passage (`Aino:`, `Oskari:`) are structure, not speech. They
 * used to be spoken aloud, which is what made a dialogue sound wrong; now they decide
 * which voice says each line and are removed before synthesis. An announcement has no
 * labels and comes back as a single turn with no speaker.
 */

/** One capitalised word then a colon, at the start of a line. */
const TURN = /^[ \t]*(\p{Lu}\p{L}{1,19}):[ \t]*(.*)$/u

export type Turn = {
  /** Null on a passage with no labels at all. */
  speaker: string | null
  text: string
}

/**
 * Turns in reading order, blank lines dropped.
 *
 * A line with no label is appended to the turn above it, so a speaker whose line wraps
 * onto a second line is still one turn in one voice. Only a single capitalised word
 * counts as a label: "Minä sanoin:" is speech and has to survive intact.
 */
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

/**
 * The voice each turn is spoken in.
 *
 * Speakers are mapped in order of first appearance, so the first speaker keeps the first
 * voice through the whole dialogue rather than swapping between turns. With one voice
 * configured, or one speaker, everything uses that voice; a third speaker cycles back to
 * the first, which is better than falling silent.
 */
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
