/**
 * Strip the inline English translations out of lessons already in the database.
 *
 * The lesson prompt used to demand that every Finnish sentence carry an English
 * translation. The Translation control on the lesson page now supplies that on request,
 * so the baked-in English is duplicated clutter — but it lives inside `tutorials.content`
 * and no prompt change can remove it retroactively.
 *
 * Deterministic, not model-driven. The two lesson kinds wrote translations differently,
 * and both shapes were read off every stored lesson before these rules were written:
 *
 *   scenario lessons — an italic-only line under the Finnish, and ` — *English*` on the
 *                      same line in the phrase list and the answer key;
 *   upload lessons   — a `*Käännös / Translation:*` label followed by a block of English.
 *
 * The guard that makes this safe: upload lessons also put *Finnish* example sentences in
 * italics under grammar bullets, and those must survive. Any line carrying ä, ö or å is
 * treated as Finnish and never removed — English does not use them, so a false reading
 * can only ever keep a line, never delete one.
 *
 * Untouched by design: the Sanasto glossary (a table, and load-bearing for the vocabulary
 * flow), English grammar explanations, and exercise instructions.
 *
 * Dry run by default. --apply writes, moving the original into `previousContent` so the
 * lesson keeps its one-level undo.
 *
 *   pnpm tsx scripts/tmp-strip-inline-english.ts                      # show every change
 *   pnpm tsx scripts/tmp-strip-inline-english.ts --apply              # write all
 *   pnpm tsx scripts/tmp-strip-inline-english.ts --apply <lectureId>  # write one
 */
import { eq } from "drizzle-orm"
import { db } from "../src/core/database/index.js"
import { lectures, tutorials } from "../src/core/database/schema.js"

/** A line holding one italic span and nothing else. */
const WHOLLY_ITALIC = /^\s*\*[^*][^]*?\*\s*$/
/** ` — *English*`, the same-line form in the phrase list and the answer key. */
const EMDASH_ITALIC = /[ \t]+[—–][ \t]+\*[^*]+\*/g
/** The label an upload lesson puts above a whole translated block. */
const TRANSLATION_LABEL = /^\s*\*\s*Käännös\s*\/\s*Translation:?\s*\*\s*$/
/** Letters English does not use. Their presence means the line is Finnish. */
const FINNISH_LETTERS = /[äöåÄÖÅ]/

export function stripInlineEnglish(content: string): { content: string; removed: string[] } {
  const removed: string[] = []
  const kept: string[] = []
  const lines = content.split("\n")

  /** Drop the trailing hard break on the Finnish line whose translation just went. */
  const dropDanglingBreak = () => {
    if (kept.length > 0) kept[kept.length - 1] = kept[kept.length - 1].replace(/[ \t]+$/, "")
  }

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index]

    // Checked before the italic rule: the label is Finnish, so the guard below would
    // otherwise keep it and orphan the English block underneath.
    if (TRANSLATION_LABEL.test(line)) {
      removed.push(line.trim())
      while (index + 1 < lines.length && lines[index + 1].trim() !== "") {
        index += 1
        removed.push(`  ↳ ${lines[index].trim()}`)
      }
      dropDanglingBreak()
      continue
    }

    if (WHOLLY_ITALIC.test(line) && !FINNISH_LETTERS.test(line)) {
      removed.push(line.trim())
      dropDanglingBreak()
      continue
    }

    kept.push(line.replace(EMDASH_ITALIC, ""))
  }

  const stripped = kept.join("\n").replace(/\n{3,}/g, "\n\n").trim()
  return { content: `${stripped}\n`, removed }
}

async function main() {
const apply = process.argv.includes("--apply")
const only = process.argv.slice(2).filter((argument) => argument !== "--apply")

const rows = await db
  .select({
    tutorialId: tutorials.id,
    lectureId: tutorials.lectureId,
    name: lectures.name,
    source: lectures.source,
    content: tutorials.content,
    previous: tutorials.previousContent,
  })
  .from(tutorials)
  .innerJoin(lectures, eq(lectures.id, tutorials.lectureId))

console.log(apply ? "APPLYING\n" : "DRY RUN — nothing is written\n")

for (const row of rows) {
  if (only.length > 0 && !only.includes(row.lectureId)) continue

  const { content, removed } = stripInlineEnglish(row.content)
  const spans = [...row.content.matchAll(EMDASH_ITALIC)].length

  console.log(`=== ${row.name} [${row.source}] ${row.lectureId}`)
  console.log(`    ${row.content.length} -> ${content.length} chars · ${removed.length} lines removed · ${spans} em-dash spans removed`)

  if (content === row.content) {
    console.log("    nothing to change\n")
    continue
  }

  for (const line of removed) console.log(`      - ${line.slice(0, 100)}`)

  if (apply) {
    await db
      .update(tutorials)
      .set({ content, previousContent: row.previous ?? row.content })
      .where(eq(tutorials.id, row.tutorialId))
    console.log(
      row.previous
        ? "    WRITTEN · previousContent already held an earlier version, left as it was"
        : "    WRITTEN · original saved to previousContent",
    )
  }
  console.log()
}
}

// Only when run directly: the verify script imports `stripInlineEnglish` from here and
// must not set off a database pass by doing so.
if ((process.argv[1] ?? "").includes("tmp-strip-inline-english")) {
  await main()
  process.exit(0)
}
