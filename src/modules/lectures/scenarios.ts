/**
 * The situations a scenario lecture can be built from.
 *
 * Each preset carries a `brief` as well as a label. The label alone ("At the pharmacy")
 * leaves the model to invent the whole situation, and it tends to produce the same
 * generic exchange every time; the brief names who speaks, where, and what the student
 * is meant to walk away able to do, so two lectures from the same preset still differ
 * but both stay useful.
 *
 * `custom` has no brief — the student writes one.
 */
export const LECTURE_SCENARIOS = {
  "taxi-driver-passenger": {
    label: "Taxi driver and passenger",
    brief:
      "A taxi driver and a passenger in Finland. Cover hailing or booking a ride, giving "
      + "an address and directions, asking the fare and how to pay, small talk about traffic "
      + "and weather, and arriving and thanking the driver.",
  },
  "shopping-mall": {
    label: "Shopping mall",
    brief:
      "A customer in a Finnish shopping centre. Cover finding a shop or department, asking "
      + "about sizes, colours and prices, trying something on, discounts and offers, paying "
      + "at the till, and asking about returns or receipts.",
  },
  neighbour: {
    label: "Conversation with neighbour",
    brief:
      "Two neighbours in a Finnish apartment building or street. Cover greetings and small "
      + "talk, introducing yourself, talking about the building, shared laundry or rubbish "
      + "sorting, asking a small favour, noise, and arranging to meet.",
  },
  cafe: {
    label: "At a café or restaurant",
    brief:
      "A customer and staff in a Finnish café or restaurant. Cover being seated, reading a "
      + "menu, ordering food and drink, dietary needs and allergies, asking for the bill, "
      + "paying and tipping norms, and complimenting or complaining politely.",
  },
  "public-transport": {
    label: "On public transport",
    brief:
      "A traveller using Finnish buses, trams or trains. Cover buying and validating a "
      + "ticket, asking which line goes where, stops and changes, timetables and delays, "
      + "asking a fellow passenger for help, and announcements you will hear.",
  },
  pharmacy: {
    label: "At the pharmacy",
    brief:
      "A customer at a Finnish apteekki. Cover describing a symptom, asking for something "
      + "over the counter, collecting a prescription, asking about dosage and side effects, "
      + "asking what is covered, and being referred to a doctor.",
  },
} as const

export type LectureScenarioKey = keyof typeof LECTURE_SCENARIOS

/** The custom option is a value the student may pick, but it carries no preset brief. */
export const CUSTOM_SCENARIO = "custom" as const

export const SCENARIO_VALUES = [CUSTOM_SCENARIO, ...Object.keys(LECTURE_SCENARIOS)] as [
  string,
  ...string[],
]

export const MIN_SCENARIO_PAGES = 1
export const MAX_SCENARIO_PAGES = 3

/**
 * How demanding a generated lecture should be.
 *
 * Expressed as CEFR/YKI guidance rather than the bare word "hard", because a model
 * told only to "make it harder" reaches for rarer vocabulary while keeping the same
 * simple sentence shapes. Naming the level, the structures and the register is what
 * actually changes the Finnish.
 */
export const LECTURE_DIFFICULTIES = {
  normal: {
    label: "Normal",
    hint: "Everyday Finnish, A2-B1",
    guidance:
      "Pitch the Finnish at A2-B1 (YKI 2-3). Keep sentences short and readable aloud. "
      + "Prefer the most common everyday words, the present tense, and the simple past "
      + "where it is natural. Translate every Finnish sentence into English.",
  },
  hard: {
    label: "Hard",
    hint: "Demanding Finnish, B2-C1",
    guidance:
      "Pitch the Finnish at B2-C1 (YKI 4-5). Use longer sentences with subordinate "
      + "clauses, participles and the passive. Include idiomatic expressions and, where "
      + "a native speaker would really use it, spoken Finnish (puhekieli) — and say so "
      + "in the notes when you do. Where the situation involves officials or paperwork, "
      + "use the real institutional wording rather than a simplified version. Keep the "
      + "English translations, but explain the difficulty rather than avoiding it.",
  },
} as const

export type LectureDifficulty = keyof typeof LECTURE_DIFFICULTIES

export const DIFFICULTY_VALUES = Object.keys(LECTURE_DIFFICULTIES) as [string, ...string[]]

export const DEFAULT_DIFFICULTY: LectureDifficulty = "normal"

/** The level instructions for a lecture, falling back to normal for unknown values. */
export function difficultyGuidance(difficulty: string): string {
  const level = LECTURE_DIFFICULTIES[difficulty as LectureDifficulty]
  return (level ?? LECTURE_DIFFICULTIES[DEFAULT_DIFFICULTY]).guidance
}

/** What the student asked for, as one brief the prompt can use. */
export function scenarioBrief(scenario: string, description: string | null): string {
  if (scenario === CUSTOM_SCENARIO) return (description ?? "").trim()
  const preset = LECTURE_SCENARIOS[scenario as LectureScenarioKey]
  if (!preset) return (description ?? "").trim()
  const extra = description?.trim()
  return extra ? `${preset.brief}\n\nThe student added: ${extra}` : preset.brief
}

/** The human name for a scenario, for lecture titles and headings. */
export function scenarioLabel(scenario: string): string {
  if (scenario === CUSTOM_SCENARIO) return "Custom scenario"
  return LECTURE_SCENARIOS[scenario as LectureScenarioKey]?.label ?? scenario
}
