/**
 * Drives the real `streamTutorialTranslation` and reports what the student would see.
 *
 * The translation route has no test and needs a live model, so this is the only way to
 * check the whole path: batching, the two-pass retry, the events, and whether the run was
 * stored. `res` is a stub that records the SSE frames instead of writing a socket — all the
 * service asks of it is `setHeader`, `flushHeaders`, `write` and `end`.
 *
 * `refresh` discards the stored row and asks the model again, which is the only way to see
 * a changed prompt — a stored translation is keyed on the lesson's hash, not the prompt's.
 *
 *   pnpm tsx scripts/tmp-translate-run.ts <lectureId> [refresh]
 */
import { eq } from "drizzle-orm"
import { db } from "../src/core/database/index.js"
import { lectures, tutorials, tutorialTranslations } from "../src/core/database/schema.js"
import { streamTutorialTranslation } from "../src/modules/tutorials/translation.service.js"

const lectureId = process.argv[2]!
const [lecture] = await db.select().from(lectures).where(eq(lectures.id, lectureId)).limit(1)
if (!lecture) throw new Error(`no lecture ${lectureId}`)

const events: { event: string; payload: Record<string, unknown> }[] = []
const res = {
  setHeader: () => res,
  flushHeaders: () => {},
  end: () => {},
  write: (chunk: string) => {
    const event = /event: (\w+)/.exec(chunk)?.[1] ?? "?"
    const data = /data: (.*)/.exec(chunk)?.[1] ?? "{}"
    events.push({ event, payload: JSON.parse(data) })
    return true
  },
} as never

const startedAt = Date.now()
await streamTutorialTranslation(lectureId, lecture.userId, res, {
  refresh: process.argv[3] === "refresh",
  isAdmin: true,
})

const translatedBlocks = new Set<number>()
for (const { event, payload } of events) {
  if (event === "meta") console.log(`meta: total=${payload.total} stored=${payload.stored}`)
  if (event === "batch") {
    for (const block of payload.blocks as { index: number; logical: string }[]) {
      if (block.logical) translatedBlocks.add(block.index)
    }
  }
  if (event === "warning") console.log(`WARNING: ${payload.message}`)
  if (event === "error") console.log(`ERROR: ${payload.code} ${payload.message}`)
  if (event === "done") console.log(`done: partial=${payload.partial ?? false}`)
}

const total = Number(events.find((e) => e.event === "meta")?.payload.total ?? 0)
console.log(`\ntranslated ${translatedBlocks.size} block(s) with English, of ${total} total`)
console.log(`elapsed ${((Date.now() - startedAt) / 1000).toFixed(1)}s`)

const [tutorial] = await db
  .select({ id: tutorials.id })
  .from(tutorials)
  .where(eq(tutorials.lectureId, lectureId))
  .limit(1)
const stored = await db
  .select({ hash: tutorialTranslations.contentHash })
  .from(tutorialTranslations)
  .where(eq(tutorialTranslations.tutorialId, tutorial!.id))
console.log(`stored in database: ${stored.length > 0 ? "yes" : "no"}`)

process.exit(0)
