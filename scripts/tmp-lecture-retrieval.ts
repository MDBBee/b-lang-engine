/**
 * Print what the taxi lecture retrieves for each exam area, with no model call.
 * Mirrors lecture.service.ts#buildTaxiLectureRequest: getSources(id) at the
 * default source cap, then searchPassages at PASSAGES_PER_SECTION.
 */
import { TAXI_EXAM_SECTIONS } from "../src/modules/taxi-exam/questions.js"
import {
  getSources,
  searchPassages,
  sectionSearchTerms,
} from "../src/modules/taxi-exam/services/knowledge-base.service.js"

const limit = Number(process.argv[2] ?? 7)
const only = process.argv[3]
const sourceLimit = process.argv[4] ? Number(process.argv[4]) : undefined

let totalChars = 0
for (const [index, section] of TAXI_EXAM_SECTIONS.entries()) {
  const area = index + 1
  if (only && String(area) !== only) continue
  const sources = await getSources(section.id, "", sourceLimit)
  const passages = searchPassages(sources, sectionSearchTerms(section.id), { limit })
  console.log(`\n=== AREA ${area}: ${section.id} (${passages.length} passages) ===`)
  console.log(
    `  SOURCES (${sources.length}): ${sources.map((s, i) => `${i + 1}.${s.path}`).join(" ")}`,
  )
  for (const passage of passages) {
    totalChars += passage.text.length
    console.log(`  ${passage.source.path} :: ${passage.text.replace(/\s+/g, " ").slice(0, 70)}`)
  }
}
console.log(`\nTOTAL PASSAGE CHARS: ${totalChars}`)
