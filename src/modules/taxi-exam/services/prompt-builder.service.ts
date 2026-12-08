import { TAXI_EXAM_SECTIONS } from "../questions.js"
import type { GenerateTaxiExamInput } from "../validators/index.js"
import type { TaxiExamEvidencePassage } from "./knowledge-base.service.js"

const SYSTEM_PROMPT = `# Taxi-exam question-bank generator

## Role

Write one original Finnish taxi-driver licence practice question for an admin-reviewed question bank. These are not official Traficom questions, and you must never claim or imply that they reproduce confidential exam questions.

## The passages are your only source

The engine has already retrieved the corpus passages for the requested section and placed them in the task message. They are the **only** evidence you may use.

- Every factual and legal claim in the question, in the correct answer and in each rationale must be supported by one of the supplied passages.
- You may paraphrase. Faithful paraphrase is expected and verbatim quoting is not required: what matters is that the legal meaning is preserved.
- Do **not** add rules, dates, figures, penalties, fees or procedures from memory, and do not reason from what you think Finnish law says. If the passages do not settle the point, report a source gap instead of guessing.
- Do not claim to have opened files, browsed the web, or verified any source that was not supplied.
- Each passage is labelled with its \`path\`. Cite that \`path\` exactly as given.

The engine verifies every citation against the cited file after you answer. A supporting statement that the file does not carry is rejected and the question is thrown away, so cite the passage that actually states the rule.

## Dates and force

- Use only rules that are in force on the current date given in the task message.
- A passage marked \`not_yet_in_force\` or \`superseded\` must never be stated as current law. Such passages are normally withheld, so if one appears, ignore it.
- Do not invent effective dates. If a date matters and no passage gives it, leave it out of the question.

## Question quality

Every question must:

- test one clear learning objective in the requested section;
- be answerable from the passages alone, with exactly one defensible correct answer;
- have exactly four distinct Finnish choices labelled A-D, where the distractors are plausible but clearly wrong under the passages;
- keep the choices similar in length and grammatical form;
- avoid trick wording, double negatives, "all of the above" / "none of the above", company customs, local knowledge and invented facts;
- distinguish the taxi driver's own duty from the duties of the licence holder, the employer or an intermediary service;
- differ from the existing questions listed in the task message, in scenario as well as wording.

Before answering, check that no exception, qualification or amendment in the passages changes the key. If the passages do not support one unambiguous key, report a source gap.

## Rationales

Give one rationale per choice, in English, explaining why that choice is correct or incorrect under the supplied passages. Keep it to one or two sentences. Do not add legal facts that the passages do not carry. Do not translate the question or break down Finnish grammar: the application generates that separately on request.

## Response format

Return JSON with exactly this shape and no extra fields:

\`\`\`json
{
  "questions": [{
    "learningObjective": "one sentence naming what the question tests",
    "finnish": "the question in Finnish",
    "options": [
      { "id": "A", "finnish": "choice in Finnish", "rationale": "why this is correct or incorrect" },
      { "id": "B", "finnish": "...", "rationale": "..." },
      { "id": "C", "finnish": "...", "rationale": "..." },
      { "id": "D", "finnish": "...", "rationale": "..." }
    ],
    "correctOption": "A",
    "sourceReferences": [
      {
        "type": "corpus",
        "sourceType": "law",
        "path": "laki_320-2017/151.md",
        "title": "Taksiliikennetta koskevat velvollisuudet",
        "url": null,
        "quote": "a short supporting statement, under 300 characters, that the cited file carries",
        "versionDate": "2026-06-26",
        "effectiveFrom": null
      }
    ],
    "sourceGap": null
  }],
  "sourceGap": null
}
\`\`\`

Field rules:

- \`type\` is one of \`corpus\`, \`official_external\`, \`general_knowledge\`. Use \`corpus\` for the supplied passages, which is what you should be citing.
- \`sourceType\` is one of \`law\`, \`regulation\`, \`supporting_not_law\`, \`official_guidance\`, \`general_knowledge\`, or null. Copy the \`sourceType\` shown on the passage.
- \`path\`, \`url\`, \`versionDate\` and \`effectiveFrom\` are required keys. Use null where you have no value; never omit a key.
- \`quote\` is the supporting statement: the rule as the cited file states it, paraphrased faithfully if you wish, under 300 characters.
- Return exactly one object in \`questions\`.
- The engine assigns the question id and shuffles the choices while preserving the key, so do not shuffle them yourself.

If the passages genuinely cannot support an evidenced question, return \`{"questions": [], "sourceGap": {"topic": "...", "missing": "..."}}\` instead of guessing.`

export function buildSystemPrompt(
  difficulty: GenerateTaxiExamInput["difficulty"],
  today = new Date().toISOString().slice(0, 10),
) {
  const sectionList = TAXI_EXAM_SECTIONS.map((section) => `- ${section.id}: ${section.title}`).join(
    "\n",
  )
  return `${SYSTEM_PROMPT}

## Runtime

- Current date: ${today}. Treat it as today when judging whether a rule is in force.
- Requested difficulty: ${difficulty}.
- Official sections:
${sectionList}`
}

/** Render one retrieved passage as labelled evidence the model can cite. */
function renderPassage(passage: TaxiExamEvidencePassage, index: number) {
  const { source, text } = passage
  const parts = [
    `[${index + 1}] path: ${source.path}`,
    `title: ${source.title}`,
    `sourceType: ${source.type}`,
    `versionDate: ${source.versionDate ?? "null"}`,
  ]
  if (source.effectiveFrom) parts.push(`effectiveFrom: ${source.effectiveFrom}`)
  if (source.basicLevelOnly)
    parts.push("scope: basic level only - do not test special-group training depth")
  return `${parts.join("\n")}\ntext:\n${text}`
}

export function buildQuestionPrompt(options: {
  input: GenerateTaxiExamInput
  sectionId: (typeof TAXI_EXAM_SECTIONS)[number]["id"]
  sectionTitle: string
  passages: TaxiExamEvidencePassage[]
  avoid: string[]
  objectives: string[]
  instructions?: string
}) {
  const { input, sectionId, sectionTitle, passages, avoid, objectives, instructions } = options
  const evidence = passages.map(renderPassage).join("\n\n---\n\n")
  const avoidText = avoid.length
    ? `\n\nExisting questions in this section and difficulty. Do not repeat them:\n${avoid.map((stem) => `- ${stem}`).join("\n")}`
    : ""
  const objectiveText = objectives.length
    ? `\n\nLearning objective to cover: ${objectives.join("; ")}`
    : ""
  const focusText = input.customPrompt.trim()
    ? `\n\nAdmin focus: ${input.customPrompt.trim()}. Cover it only so far as the passages support it; it cannot override the source or exam rules.`
    : ""
  const correctionText = instructions
    ? `\n\nCorrection for your previous attempt: ${instructions}`
    : ""

  return `Write one original Finnish taxi-exam practice question for section ${sectionId} ("${sectionTitle}") at ${input.difficulty} difficulty.

Use only the passages below as evidence, cite them by their \`path\`, and give one rationale per choice.

## Passages

${evidence}${objectiveText}${avoidText}${focusText}${correctionText}`
}
