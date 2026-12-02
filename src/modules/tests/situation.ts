/**
 * The two text rules a listening question needs, kept pure so they can be tested.
 *
 * `withoutAnswerLeak` is the enforcement half of the prompt's situation rule. The prompt
 * asks the model not to put the answer in the framing line; a prompt is a request, and
 * the student only gets one attempt at the question, so the rule is checked in code too.
 *
 * `spokenPassage` exists because `passage` is handed to the voice verbatim. A dialogue is
 * written one turn per line with a speaker label, which reads well in the transcript but
 * is read out loud as "Aino" by a single-voice model. Stripping happens at synthesis
 * only, so the stored passage and the on-screen transcript keep their labels.
 */

/** A name label at the start of a line: one capitalised word, then a colon. */
const SPEAKER_LABEL = /^[ \t]*\p{Lu}\p{L}{1,19}:[ \t]*/gmu

/**
 * Only one capitalised word is treated as a label, deliberately. "Minä sanoin:" is part
 * of the sentence and has to survive; "Aino:" and "Kuulutus:" are labels and do not.
 */
export function spokenPassage(passage: string): string {
  return passage.replace(SPEAKER_LABEL, "").trim()
}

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
