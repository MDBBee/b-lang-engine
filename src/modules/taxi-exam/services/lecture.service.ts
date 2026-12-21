/**
 * The single shared "Taxi exam lecture": a Finnish study summary of the rules a taxi
 * driver in Finland must know, generated from the legal corpus one exam area at a time.
 *
 * It is a real `lectures` row with `source: "taxi"` and `isDefault: true`, so the whole
 * tutorial pipeline — generation, streaming, editing, translation, export, focus mode —
 * works on it unchanged (`canManageTutorial` lets any admin manage an `isDefault` lecture,
 * `verifyLectureAccess` lets every signed-in user read one). The only taxi-specific piece
 * is the prompt below, reached from `buildTutorialRequest`'s `source === "taxi"` branch.
 *
 * There is exactly one such row. `source: "taxi"` is filtered out of `getUserLectures` and
 * the admin Public list so it never appears as an ordinary lecture an admin might unpublish.
 */
import { eq } from "drizzle-orm"
import { db } from "../../../core/database/index.js"
import { lectures, tutorials } from "../../../core/database/schema.js"
import { TAXI_EXAM_SECTIONS } from "../questions.js"
import { getSources, searchPassages, sectionSearchTerms } from "./knowledge-base.service.js"

export const TAXI_LECTURE_SOURCE = "taxi"
const TAXI_LECTURE_NAME = "Taksinkuljettajan tutkinto"

/** Passages fed to the model per exam area. Enough to ground the rules, well under the
 *  input ceiling once all five areas are summed (each passage caps at 1200 chars). */
const PASSAGES_PER_SECTION = 10

/**
 * Five exam areas with tables is far longer than an upload lesson (8000), and reasoning
 * tokens count against this limit on OpenRouter — so it follows the translation service's
 * 32000 rather than the upload budget.
 */
const TAXI_LECTURE_MAX_TOKENS = 32000

export async function getTaxiLecture() {
  const [lecture] = await db
    .select()
    .from(lectures)
    .where(eq(lectures.source, TAXI_LECTURE_SOURCE))
    .limit(1)
  if (!lecture) return { lecture: null, tutorial: null }

  const [tutorial] = await db
    .select()
    .from(tutorials)
    .where(eq(tutorials.lectureId, lecture.id))
    .limit(1)
  return { lecture, tutorial: tutorial ?? null }
}

/** Find the taxi lecture or create it. Idempotent: the row is app-wide, not per admin. */
export async function ensureTaxiLecture(userId: string) {
  const existing = await getTaxiLecture()
  if (existing.lecture) return existing

  const [lecture] = await db
    .insert(lectures)
    .values({ userId, name: TAXI_LECTURE_NAME, source: TAXI_LECTURE_SOURCE, isDefault: true })
    .returning()
  return { lecture, tutorial: null }
}

const systemPrompt = `You are a Finnish-language tutor preparing an adult for the Finnish taxi-driver exam (taksinkuljettajan koe). You write one complete study lecture, in Finnish, that summarises the rules a taxi driver in Finland must know, grounded ONLY in the legal source passages given in the user message.

=== LANGUAGE ===
- Write the lecture in Finnish. Headings, rule explanations and notes are all Finnish.
- Do NOT translate Finnish sentences inline. A learner who wants English presses Translation on the lesson, which adds it under each block, so an inline translation is duplicated clutter.
- Two exceptions, both required: every section heading is written "Suomi / English" (the Finnish name, a slash, the English name), and every vocabulary table keeps its English column. Nothing else carries English.

=== OUTPUT ===
- Markdown only. No preamble, no sign-off, no commentary about the task itself.
- Begin with a single "# " title line in Finnish (for example "# Taksinkuljettajan tutkinto"), and put nothing above it. Follow it with one or two Finnish sentences saying what the lecture covers.
- Never output JSON, YAML, or code fences around the whole lecture.

=== USE THE SOURCES ===
- Build every rule from the SOURCE PASSAGES in the user message. Do not invent rules, numbers, euro amounts or deadlines the sources do not state.
- Quote the sources' own Finnish terms, numbers and names rather than paraphrasing them away.
- If a section's sources are thin, write what they support and keep that section short rather than padding it.

=== REQUIRED STRUCTURE ===
- One "## " section per exam area listed in the user message, in the given order, each heading written "<Finnish> / <English>".
- Under each section heading, in this order:
  1. 4-8 short Finnish bullet points, each stating one concrete rule or obligation a driver must follow.
  2. A markdown table with the columns | Suomi | English | Huom. | holding 8-15 Finnish words and expressions the section uses. The Huom. column must say something useful on every row — the case the word takes, the situation it applies to, or a short clarification. Never leave it empty or a dash.

=== LENGTH AND TONE ===
- A focused study summary, not an exhaustive legal text. Be clear and practical.
- Plain Finnish an exam candidate at about B1 level can follow.

=== ROBUSTNESS ===
- If a section's material is thin or partly garbled, use what is legible and write the section anyway.
- Never reply with a question, a refusal, or a request for clarification. Never return an empty lecture.`

/**
 * What to send the model for the taxi lecture: the five exam areas, each with the top
 * corpus passages retrieved for its own Finnish search terms. One call produces the whole
 * sectioned lecture, which is what lets it reuse the shared streaming and save pipeline.
 */
export async function buildTaxiLectureRequest(): Promise<{
  systemPrompt: string
  userContent: string
  maxTokens: number
}> {
  const areas = await Promise.all(
    TAXI_EXAM_SECTIONS.map(async (section, index) => {
      const sources = await getSources(section.id)
      const passages = searchPassages(sources, sectionSearchTerms(section.id), {
        limit: PASSAGES_PER_SECTION,
      })
      const body = passages.length
        ? passages.map((passage) => passage.text).join("\n\n")
        : "(no source passages were retrieved for this area)"
      return `=== EXAM AREA ${index + 1}: ${section.title} ===\n${body}`
    }),
  )

  return {
    systemPrompt,
    userContent:
      "Write the taxi-driver study lecture from these legal source passages, grouped by " +
      "exam area. Keep the areas in this order and use the English area name as the English " +
      "half of each section heading.\n\n" +
      areas.join("\n\n"),
    maxTokens: TAXI_LECTURE_MAX_TOKENS,
  }
}
