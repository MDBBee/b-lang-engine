import { eq } from "drizzle-orm"
import { db } from "../src/core/database/index.js"
import { tutorials } from "../src/core/database/schema.js"
import { stripInlineEnglish } from "./tmp-strip-inline-english.js"

const checks: Record<string, { mustKeep: string[]; mustDrop: string[] }> = {
  "6807c95c-14d8-4faf-97cd-f8a42f1485d8": {
    mustKeep: ["Olga ei osta jäätelöä, koska hän säästää rahaa.", "Minun äidinkieleni on englanti", "**koska** = because", "**Myyjä:** Kiitos, moi moi!"],
    mustDrop: ["Käännös / Translation", "**Seller:** Hello.", "Olga lives in Puistola"],
  },
  "824ccd69-485c-4742-a1fc-1da3e86d4b7e": {
    mustKeep: ["Aino on Tampereen kauppakeskus Ratinaassa", "| kuitti | receipt |", "## Sanasto / Vocabulary", "Use *Missä on…?*", "Etsin mustaa ________."],
    // The em-dash form specifically: the bare phrase also appears as a parenthetical gloss
    // inside the Sanasto note column, which is glossary text and deliberately kept.
    mustDrop: ["Aino is at the Ratina shopping centre", "— *How much does this cost?*", "I’ll take this dark blue jacket"],
  },
}

for (const [lectureId, { mustKeep, mustDrop }] of Object.entries(checks)) {
  const [row] = await db.select().from(tutorials).where(eq(tutorials.lectureId, lectureId)).limit(1)
  const { content } = stripInlineEnglish(row!.content)
  console.log(`\n=== ${lectureId}`)
  for (const text of mustKeep) console.log(`  ${content.includes(text) ? "OK  kept" : "FAIL lost"}: ${text.slice(0, 60)}`)
  for (const text of mustDrop) console.log(`  ${content.includes(text) ? "FAIL still there" : "OK  removed"}: ${text.slice(0, 60)}`)
}
process.exit(0)
