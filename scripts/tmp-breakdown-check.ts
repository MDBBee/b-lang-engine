/**
 * What the rewritten deep prompt actually produces, for one noun and one verb.
 *
 * Nothing else exercises it: the unit tests only cover `parseTranslation`, and typecheck
 * says nothing about a model refusing an 8000-token cap. Prints the shape — headings,
 * table rows, finish_reason, tokens, duration — and not the markdown, so a run is cheap to
 * read. `--print` dumps the markdown of the first word if the shape looks wrong.
 *
 * Defaults to the first model on the tutorial chain, which is where a real request starts;
 * `--model=<id>` checks another, since the free models differ wildly in how long an answer
 * this size takes them.
 *
 *   pnpm exec tsx scripts/tmp-breakdown-check.ts [word ...] [--print] [--shallow] [--model=id]
 */
import "dotenv/config"
import { generateVocabularyBreakdown } from "../src/modules/vocabulary/breakdown.js"
import { getModelList } from "../src/core/llm/catalogue.js"

const args = process.argv.slice(2)
const print = args.includes("--print")
const depth = args.includes("--shallow") ? "shallow" : "deep"
const words = args.filter((a) => !a.startsWith("--"))
const subjects = words.length ? words : ["kirjasto", "lukea", "nopea"]

const chosen = args.find((a) => a.startsWith("--model="))?.slice("--model=".length)
const models = await getModelList("tutorial")
if (models.length === 0) throw new Error("No model in the catalogue can generate a breakdown.")
const model = chosen ?? models[0]!
console.log(`model: ${model}   depth: ${depth}\n`)

for (const word of subjects) {
  const startedAt = Date.now()
  try {
    const { markdown, translation } = await generateVocabularyBreakdown({ word, depth, model })
    const headings = markdown.match(/^##\s+.+$/gm)?.map((h) => h.replace(/^##\s+/, "")) ?? []
    const rows = markdown.split("\n").filter((l) => l.trim().startsWith("|")).length
    console.log(
      `${word}: ${Date.now() - startedAt}ms, ${markdown.length} chars, gloss=${translation}`,
    )
    console.log(`  headings (${headings.length}): ${headings.join(" | ")}`)
    console.log(`  table lines: ${rows}`)
    if (print && word === subjects[0]) console.log(`\n${markdown}\n`)
  } catch (error) {
    console.log(`${word}: FAILED after ${Date.now() - startedAt}ms`)
    console.log(`  ${error instanceof Error ? `${error.name}: ${error.message}` : String(error)}`)
    console.log(`  status: ${(error as { status?: number }).status ?? "none"}`)
  }
}
