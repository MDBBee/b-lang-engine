export const TAXI_EXAM_SECTIONS = [
  {
    id: "passenger-assistance-safety",
    title: "Passenger assistance and safety",
    examQuestions: 15,
    minimumCorrect: 12,
  },
  {
    id: "special-passenger-needs",
    title: "Special needs of passenger groups",
    examQuestions: 15,
    minimumCorrect: 12,
  },
  {
    id: "customer-service",
    title: "Taxi customer-service situations",
    examQuestions: 10,
    minimumCorrect: 7,
  },
  {
    id: "driver-rights-obligations",
    title: "Driver rights and obligations",
    examQuestions: 10,
    minimumCorrect: 7,
  },
  {
    id: "transport-traffic-safety",
    title: "Transport and traffic safety factors",
    examQuestions: 10,
    minimumCorrect: 7,
  },
] as const

export const MAX_ALL_SECTION_QUESTIONS = 12

export type TaxiExamSectionId = (typeof TAXI_EXAM_SECTIONS)[number]["id"]
export type TaxiExamDifficulty = "normal" | "hard"

export type TaxiExamTranslation = {
  literal: string
  logical: string
}

export type TaxiExamOption = {
  id: "A" | "B" | "C" | "D"
  finnish: string
  rationale?: string
  translation?: TaxiExamTranslation
}

export type TaxiExamQuestionSource = {
  type: "corpus" | "official_external" | "general_knowledge"
  sourceType?:
    "law" | "regulation" | "supporting_not_law" | "official_guidance" | "general_knowledge"
  path: string | null
  title: string
  url: string | null
  quote: string
  supportingPassage?: string | null
  versionDate: string | null
  lastAmendments?: string | null
  effectiveFrom: string | null
}

export type TaxiExamQuestion = {
  id: string
  topic: TaxiExamSectionId
  learningObjective: string
  finnish: string
  translation?: TaxiExamTranslation
  options: TaxiExamOption[]
  correctOption: TaxiExamOption["id"]
  sourceTitle: string
  sourceUrl: string | null
  sources?: TaxiExamQuestionSource[]
  needsReview?: boolean
  similarTo?: { questionId: string; similarity: number }
}

export type TaxiExamQuestionHelp = {
  questionId: string
  question: TaxiExamTranslation
  options: ({ optionId: string } & TaxiExamTranslation)[]
}

export type TaxiExamDuplicateWarning = {
  questionId: string
  matchQuestion: string
  matchSetTitle: string
  similarity: number
  kind: "exact" | "possible"
}

export type TaxiExamAnswer = {
  optionId?: TaxiExamOption["id"]
  checked: boolean
  skipped?: boolean
}
