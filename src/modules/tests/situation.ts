const MIN_CONTENT_LENGTH = 4

function contentWords(text: string): string[] {
  return (text.toLocaleLowerCase().match(/\p{L}+/gu) ?? []).filter(
    (word) => word.length >= MIN_CONTENT_LENGTH,
  )
}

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
