const DIALOGUE_TURN = /^\*\*\p{Lu}[^*\n]{0,39}:\*\*\s/u

export function splitMarkdownBlocks(content: string): string[] {
  const blocks: string[] = []
  let lines: string[] = []
  let insideFence = false

  const flush = () => {
    if (lines.length) blocks.push(lines.join("\n").trim())
    lines = []
  }

  for (const line of content.split("\n")) {
    if (/^\s*```/.test(line)) insideFence = !insideFence
    if (!insideFence && !line.trim()) {
      flush()
    } else {
      if (!insideFence && DIALOGUE_TURN.test(line)) flush()
      lines.push(line)
    }
  }

  flush()
  return blocks
}
