/**
 * Split markdown on blank lines and on dialogue turns, keeping fenced code whole.
 *
 * A dialogue is written one turn per line with no blank line between turns, so a
 * blank-line split alone made a whole conversation a single block: its English then
 * rendered once under the last turn instead of under the line it translates. A line
 * opening `**Name:**` therefore starts a new block too.
 *
 * The column-zero anchor and the uppercase-letter requirement are both deliberate. An
 * indented `**Name:**` belongs to a list item or a quote, and splitting there would tear
 * that structure apart; `**1:**` is an answer-list entry, not a speaker. Every generated
 * turn sits at column zero and names a person.
 *
 * This file is the engine's half of a contract: `b-lang-view/lib/markdown-blocks.ts` holds
 * the same rule, and the two must stay the same, or a stored pair would describe a block
 * the student never sees and the English would sit under the wrong Finnish. It lives here,
 * free of any database import, so it can be tested on its own.
 */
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
