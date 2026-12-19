/**
 * Proves `buildTaxiLectureRequest()` retrieves real corpus passages for all five exam
 * areas, without a model call. Reads the corpus off disk only; no DB query runs, so a
 * dummy DATABASE_URL (config.ts needs the var present, drizzle opens nothing) is enough:
 *
 *   DATABASE_URL="postgres://x" pnpm exec tsx scripts/tmp-taxi-lecture-input.ts
 */
import { buildTaxiLectureRequest } from "../src/modules/taxi-exam/services/lecture.service.js"

const { systemPrompt, userContent, maxTokens } = await buildTaxiLectureRequest()

for (const area of userContent.split(/=== EXAM AREA /).slice(1)) {
  const title = area.split("\n")[0]?.trim()
  const empty = area.includes("(no source passages")
  console.log(`AREA ${title} | chars=${area.length} | ${empty ? "EMPTY — no passages!" : "ok"}`)
}

console.log(
  `\nsystem=${systemPrompt.length} chars · userContent=${userContent.length} chars ` +
    `(~${Math.ceil(userContent.length / 4)} input tokens) · maxTokens=${maxTokens}`,
)
