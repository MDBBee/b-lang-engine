/**
 * The enforcement half of the prompt's situation rule, kept pure so it can be tested.
 *
 * The prompt asks the model not to put the answer in the framing line. A prompt is a
 * request, and the student only gets one attempt at the question, so the rule is checked
 * in code too.
 *
 * Speaker labels are handled in `core/tts/turns.ts` instead: they now decide which voice
 * reads each line, so stripping and splitting are one job and live together.
 */

/** Words long enough to carry meaning; Finnish function words are shorter than this. */
const MIN_CONTENT_LENGTH = 4

function contentWords(text: string): string[] {
  return (text.toLocaleLowerCase().match(/\p{L}+/gu) ?? []).filter(
    (word) => word.length >= MIN_CONTENT_LENGTH,
  )
}

/**
 * The framing line, or null when it gives the answer away.
 *
 * Matching is by substring rather than whole word because Finnish inflects: an option
 * "Opettaja" leaks through a situation that says "Opettajan ja opiskelijan keskustelu",
 * and only a stem comparison catches that. Erring towards nulling is the safe direction —
 * a missing framing line costs orientation, a leaking one costs the question.
 */
export function withoutAnswerLeak(
  situation: string | null | undefined,
  options: unknown,
  correctAnswer: string,
): string | null {
  const line = situation?.trim()
  if (!line) return null

  const haystack = line.toLocaleLowerCase()
  const answers = [
    correctAnswer,
    ...(Array.isArray(options) ? options.filter((o): o is string => typeof o === "string") : []),
  ]

  for (const answer of answers) {
    for (const word of contentWords(answer)) {
      if (haystack.includes(word)) return null
    }
  }

  return line
}
