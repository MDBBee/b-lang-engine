import { LEVEL_LABELS, type YkiLevel, type YkiPart, type YkiTaskType } from "./blueprint.js"
import {
  itemCountsFor,
  LEVEL_LENGTHS,
  MONOLOGUE_PREP_SECONDS,
  MONOLOGUE_SPEAK_SECONDS,
  OPINION_TALK_PREP_SECONDS,
  OPINION_TALK_SPEAK_SECONDS,
} from "./content.js"

export const YKI_TOPICS = [
  "housing",
  "work",
  "health",
  "services",
  "school",
  "transport",
  "free time",
  "environment",
  "media",
] as const

export type YkiTopic = (typeof YKI_TOPICS)[number]

const GENRES = "news report, advertisement, public notice, opinion piece or interview"

const COMMON_RULES = [
  "Write original Finnish. Never copy or adapt text from the official YKI materials, Yle or any other published source.",
  "Use natural, idiomatic Finnish that a Finn would actually write or say.",
  "Invent no real people, companies, brands or institutions. Use ordinary first names and made-up organisations.",
  "Keep the register and sentence length right for the stated CEFR level.",
  "Write the whole task in Finnish. Do not translate anything into English.",
]

const SHAPE_RULES: Record<YkiTaskType, string[]> = {
  true_false: [
    "Each statement is true or false on the evidence of the text alone, never on world knowledge.",
    "Mix true and false statements; do not make them alternate predictably.",
    "Paraphrase rather than reusing the text's own wording where a paraphrase is natural.",
  ],
  multiple_choice: [
    "Each question has exactly 3 options.",
    "Exactly one option is right, and the text alone settles it.",
    "The two wrong options must be plausible to someone who read carelessly, not absurd.",
    "Spread the right answer across positions 0, 1 and 2.",
  ],
  short_answer: [
    "Each question is answered by a word or a short phrase from the text.",
    "List every reasonable wording of the right answer in acceptedAnswers, inflected forms included.",
    "Give 1 point for a one-part answer and 2 points where the answer has two parts.",
  ],
  informal_message: [
    "Write a prompt for a short informal message to a friend or a relative.",
    "Give 4 or 5 points the writer must cover.",
    "The points must be answerable within the stated minimum length.",
    "Address the learner as sinä and keep the tone familiar.",
  ],
  formal_message: [
    "Write a prompt for a short formal message to an official, a landlord, a school or a company.",
    "Give 4 or 5 points the writer must cover.",
    "The situation must call for polite, formal Finnish.",
  ],
  opinion_text: [
    "Write exactly 2 topics the learner may choose between.",
    "Each topic has a short title and 3 or 4 guiding questions.",
    "Both topics must invite an opinion, not a description of facts.",
  ],
  monologue: [
    "Write one topic and exactly 5 questions about it.",
    `The learner prepares for ${MONOLOGUE_PREP_SECONDS} seconds and then speaks for ${MONOLOGUE_SPEAK_SECONDS} seconds.`,
    "The questions move from easy and concrete to more reflective.",
  ],
  dialogue: [
    "Write a short everyday conversation the learner takes part in.",
    "partner is one capitalised Finnish first name and nothing else, for example Aino.",
    "Every partnerLine begins with that name, a colon and a space, so that the voice can be chosen.",
    "Write exactly 6 turns. Each turn has the partner's line, a Finnish instruction telling the learner what to say, and speakSeconds between 10 and 25.",
    "closingLine is the partner's last line and also begins with the name and a colon.",
    "scene tells the learner in Finnish where they are and who they are talking to.",
  ],
  situation: [
    "Write one short everyday situation the learner must handle out loud.",
    "The prompt says in Finnish where the learner is and what they must say or ask.",
    "speakSeconds is between 20 and 30.",
  ],
  opinion_talk: [
    "Write exactly 2 topics the learner may choose between.",
    "Each topic has a short title and 5 to 7 guiding questions.",
    `The learner prepares for ${OPINION_TALK_PREP_SECONDS} seconds and speaks for ${OPINION_TALK_SPEAK_SECONDS} seconds.`,
    "Both topics must invite an opinion and allow disagreement.",
  ],
}

function itemCountRule(part: YkiPart, taskType: YkiTaskType): string | null {
  const counts = itemCountsFor(part, taskType)
  if (!counts) return null

  const [min, max] = counts
  const what = taskType === "true_false" ? "statements" : "questions"
  const many = min === max ? `exactly ${min}` : `${min} to ${max}`
  const where = part === "listening" ? " for each segment" : ""

  return `Write ${many} ${what}${where}. This is a hard limit: a task with any other number is thrown away.`
}

function writingLength(level: YkiLevel, taskType: YkiTaskType): number {
  const lengths = LEVEL_LENGTHS[level]
  return taskType === "opinion_text" ? lengths.opinionMinWords : lengths.messageMinWords
}

function partRules(level: YkiLevel, part: YkiPart, taskType: YkiTaskType): string[] {
  if (part === "reading") {
    const [shortest, longest] = LEVEL_LENGTHS[level].passageWords
    return [
      `Write one Finnish reading passage of ${shortest} to ${longest} words in the style of a ${GENRES}.`,
      "The passage must stand on its own and need no outside knowledge.",
    ]
  }

  if (part === "listening") {
    return [
      "Write a listening task made of 1 to 3 short spoken segments. Each segment is read aloud by a voice, so write only what is actually spoken.",
      "situation is one Finnish sentence framing what the recording is and who speaks. It is shown on screen and is never read aloud, so it must not give away any answer.",
      "Where a segment is a conversation, begin each line with the speaker's capitalised first name, a colon and a space, as in 'Aino: Hei.' That is what picks the voice.",
      "answerSeconds is how long the learner gets to answer that segment's questions, between 10 and 40.",
    ]
  }

  if (part === "writing") {
    return [
      "Write a writing task. The learner answers in Finnish by typing.",
      `The learner writes at least ${writingLength(level, taskType)} words.`,
    ]
  }

  return ["Write a speaking task. The learner answers in Finnish out loud and is recorded."]
}

export type YkiPromptInput = {
  level: YkiLevel
  cefr: string
  part: YkiPart
  taskType: YkiTaskType
  topic: string
  avoidTitles: string[]
}

export function buildYkiPrompt(input: YkiPromptInput): { system: string; user: string } {
  const countRule = itemCountRule(input.part, input.taskType)
  const rules = [
    ...partRules(input.level, input.part, input.taskType),
    ...(countRule ? [countRule] : []),
    ...SHAPE_RULES[input.taskType],
    ...COMMON_RULES,
  ]

  const system = [
    `You write practice tasks for the Finnish National Certificate of Language Proficiency (YKI). Exam level: ${LEVEL_LABELS[input.level]}.`,
    "You are a Finnish language teacher writing fresh material. Everything you write is your own.",
    "",
    "Rules:",
    ...rules.map((rule) => `- ${rule}`),
  ].join("\n")

  const avoid =
    input.avoidTitles.length > 0
      ? [
          "",
          "These titles already exist. Write about something else, and give your task a different title:",
          ...input.avoidTitles.map((title) => `- ${title}`),
        ].join("\n")
      : ""

  const user = [
    `CEFR level: ${input.cefr}`,
    `Exam part: ${input.part}`,
    `Task type: ${input.taskType}`,
    `Everyday topic: ${input.topic}`,
    "",
    "Also give the task a short Finnish title of 2 to 5 words naming what it is about.",
    avoid,
  ].join("\n")

  return { system, user }
}
