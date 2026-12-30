import { eq } from "drizzle-orm"
import { db } from "../../core/database/index.js"
import { lectures, lectureFiles, lectureImages } from "../../core/database/schema.js"
import {
  buildScenarioLectureSystemPrompt,
  buildScenarioLectureUserPrompt,
  scenarioLectureMaxTokens,
} from "../../core/llm/lecture-prompts.js"
import { studentGuidanceBlock } from "../../core/llm/test-prompts.js"
import {
  MAX_SCENARIO_PAGES,
  MIN_SCENARIO_PAGES,
  difficultyGuidance,
  scenarioBrief,
  scenarioLabel,
} from "../lectures/scenarios.js"
import { buildTaxiLectureRequest } from "../taxi-exam/services/lecture.service.js"
import { TutorialError } from "./service.js"
import type { LectureRow } from "./service.js"

export async function collectLectureContent(lectureId: string): Promise<{
  lectureName: string
  extractedText: string[]
  imageDescriptions: Array<{ ocrText: string | null; visionDescription: string | null }>
}> {
  const [lecture] = await db.select().from(lectures).where(eq(lectures.id, lectureId)).limit(1)

  if (!lecture) throw new TutorialError("Lecture not found", "LECTURE_NOT_FOUND", 404)

  const files = await db.select().from(lectureFiles).where(eq(lectureFiles.lectureId, lectureId))

  if (files.length === 0) {
    throw new TutorialError("No files in lecture", "TUTORIAL_NO_FILES", 400)
  }

  const incomplete = files.filter((f) => f.extractionStatus !== "completed")
  if (incomplete.length > 0) {
    throw new TutorialError("Some files are still being extracted", "TUTORIAL_EXTRACTION_PENDING")
  }

  const extractedText = files
    .map((f) => f.extractedText)
    .filter((t): t is string => t !== null && t.length > 0)

  if (extractedText.length === 0) {
    throw new TutorialError("No extracted text available", "TUTORIAL_NO_CONTENT")
  }

  const imageDescriptions: Array<{ ocrText: string | null; visionDescription: string | null }> = []
  for (const file of files) {
    const images = await db
      .select()
      .from(lectureImages)
      .where(eq(lectureImages.lectureFileId, file.id))
    imageDescriptions.push(...images)
  }

  return {
    lectureName: lecture.name,
    extractedText,
    imageDescriptions,
  }
}

export function buildTutorialPrompt(content: {
  lectureName: string
  extractedText: string[]
  imageDescriptions: Array<{ ocrText: string | null; visionDescription: string | null }>
}): string {
  const parts = [
    `Lecture: ${content.lectureName}`,
    "",
    "=== EXTRACTED CONTENT ===",
    ...content.extractedText,
  ]

  if (content.imageDescriptions.length > 0) {
    parts.push("", "=== IMAGE DESCRIPTION ===")
    for (const img of content.imageDescriptions) {
      if (img.ocrText) parts.push(`OCR: ${img.ocrText}`)
      if (img.visionDescription) parts.push(`Description: ${img.visionDescription}`)
      parts.push("---")
    }
  }

  return parts.join("\n")
}

const uploadSystemPrompt = (levelGuidance: string) =>
  `You are a Finnish language tutor. You turn uploaded study material into one complete, self-contained lesson for an adult learning Finnish while living in Finland.

=== LANGUAGE ===
- Write the lesson in Finnish. Headings, explanations, grammar notes and exercise instructions are all Finnish.
- Do NOT translate Finnish sentences inline. A student who wants English presses Translation on the lesson, which adds it under each block, so an inline translation is duplicated clutter.
- Two exceptions, both required: every section heading is written "Suomi / English" (the Finnish name, a slash, the English name), and the vocabulary table keeps its English column. Nothing else carries English.

=== OUTPUT ===
- Markdown only. No preamble, no sign-off, no commentary about the task itself.
- Begin with a single "# " title line, taken from the material's own topic, and put nothing above it.
- Never output JSON, YAML, or code fences around the whole lesson.
- Preserve any table that appears in the source material.

=== USE THE MATERIAL ===
- Build the lesson from the extracted content in the user message. Do not drift into unrelated topics.
- Quote the source's own Finnish sentences, names, numbers and places rather than inventing parallel ones. The student recognises this page.
- If the material is a dialogue, keep the speakers and their names.

=== REQUIRED SECTIONS, IN THIS ORDER ===
1. "## Tavoitteet / Objectives" — 3-5 bullets saying what the student will be able to do.
2. "## Teksti / The text" — the source's Finnish text, tidied into readable markdown. For a dialogue put each turn as "**Nimi:** Finnish line", one turn per paragraph.
3. "## Sanasto / Vocabulary" — a markdown table with the columns | Suomi | English | Huom. |, holding 12-25 words and expressions the text actually uses. The Huom. column must say something useful on every row — the case the word takes here, the verb type, a consonant-gradation warning, or a register note. Never leave it empty or a dash.
4. "## Rakenteet / Structures" — 2-4 grammar points this material needs. Explain each in Finnish, then give 2-3 Finnish examples drawn from or modelled on the text.
5. "## Fraasit / Useful phrases" — 6-12 ready-made Finnish phrases from the material, each with a short Finnish note on when it is used.
6. "## Harjoitukset / Practice" — 4-8 exercises mixing fill-in-the-blank, matching and short free answers, all instructions in Finnish. Put the answers under a final "### Vastaukset / Answers" heading.
7. "## Kulttuurivinkki / Culture note" — 2-4 sentences in Finnish on how this situation actually works in Finland.

=== LENGTH ===
- Aim for roughly 700-1100 words of finished lesson. Do not pad with filler, and do not drop a required section to stay short.

=== LEVEL AND TONE ===
- ${levelGuidance}
- The level above is set by the student and outranks any level implied by the material itself.
- Be warm and practical.

=== ROBUSTNESS ===
- If the material is thin or partly garbled, use what is legible and write the lesson anyway.
- Never reply with a question, a refusal, or a request for clarification. Never return an empty or partial lesson.`

const UPLOAD_MAX_TOKENS = 8000

export async function buildTutorialRequest(
  lecture: LectureRow,
  guidance?: string,
): Promise<{
  systemPrompt: string
  userContent: string
  maxTokens: number
}> {
  const levelGuidance = difficultyGuidance(lecture.difficulty)

  if (lecture.source === "scenario") {
    const pages = Math.min(
      MAX_SCENARIO_PAGES,
      Math.max(MIN_SCENARIO_PAGES, lecture.scenarioPages ?? MIN_SCENARIO_PAGES),
    )
    const scenario = lecture.scenario ?? ""
    return {
      systemPrompt: buildScenarioLectureSystemPrompt(pages, levelGuidance),
      userContent: buildScenarioLectureUserPrompt({
        lectureName: lecture.name,
        scenarioLabel: scenarioLabel(scenario),
        brief: scenarioBrief(scenario, lecture.scenarioDescription),
        pages,
        guidance,
      }),
      maxTokens: scenarioLectureMaxTokens(pages),
    }
  }

  if (lecture.source === "taxi") {
    const request = await buildTaxiLectureRequest()
    return { ...request, userContent: request.userContent + studentGuidanceBlock(guidance) }
  }

  const content = await collectLectureContent(lecture.id)
  return {
    systemPrompt: uploadSystemPrompt(levelGuidance),
    userContent: buildTutorialPrompt(content) + studentGuidanceBlock(guidance),
    maxTokens: UPLOAD_MAX_TOKENS,
  }
}
