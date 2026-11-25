export const TAXI_EXAM_SECTIONS = [
  { id: "passenger-assistance-safety", title: "Passenger assistance and safety", examQuestions: 15, minimumCorrect: 12 },
  { id: "special-passenger-needs", title: "Special needs of passenger groups", examQuestions: 15, minimumCorrect: 12 },
  { id: "customer-service", title: "Taxi customer-service situations", examQuestions: 10, minimumCorrect: 7 },
  { id: "driver-rights-obligations", title: "Driver rights and obligations", examQuestions: 10, minimumCorrect: 7 },
  { id: "transport-traffic-safety", title: "Transport and traffic safety factors", examQuestions: 10, minimumCorrect: 7 },
] as const;

export const MAX_ALL_SECTION_QUESTIONS = 12;

export type TaxiExamSectionId = (typeof TAXI_EXAM_SECTIONS)[number]["id"];
export type TaxiExamDifficulty = "normal" | "hard";
export type TaxiExamProvider = "openrouter" | "ollama" | "question_bank";
export type TaxiExamSetStatus = "ready";
export type TaxiExamAttemptStatus = "in_progress" | "completed";

/**
 * The two translations shown under a Finnish sentence.
 *
 * `literal` follows the Finnish word by word, case endings and word order included,
 * even where the English reads awkwardly — that is what shows the learner how the
 * sentence is built. `logical` is the natural English for the same meaning. Two is
 * the whole contract: anything more belongs in the tutor chat, not here.
 */
export type TaxiExamTranslation = {
  literal: string;
  logical: string;
};

export type TaxiExamOption = {
  id: "A" | "B" | "C" | "D";
  finnish: string;
  /** Finnish, generated with the question and reviewed by an admin. */
  rationale?: string;
  /** The Literal/Logical pair for this answer, from the on-demand help. */
  translation?: TaxiExamTranslation;
};

export type TaxiExamQuestionSource = {
  type: "corpus" | "official_external" | "general_knowledge";
  sourceType?: "law" | "regulation" | "supporting_not_law" | "official_guidance" | "general_knowledge";
  path: string | null;
  title: string;
  url: string | null;
  quote: string;
  /** The corpus passage verifyEvidence matched, shown to the admin for review. */
  supportingPassage?: string | null;
  versionDate: string | null;
  lastAmendments?: string | null;
  effectiveFrom: string | null;
};

export type TaxiExamQuestion = {
  id: string;
  topic: TaxiExamSectionId;
  learningObjective: string;
  finnish: string;
  /** The Literal/Logical pair for the question stem, from the on-demand help. */
  translation?: TaxiExamTranslation;
  options: TaxiExamOption[];
  correctOption: TaxiExamOption["id"];
  sourceTitle: string;
  sourceUrl: string | null;
  sources?: TaxiExamQuestionSource[];
  needsReview?: boolean;
  /** Set when the save-time paraphrase guard flagged this as a possible repeat. */
  similarTo?: { questionId: string; similarity: number };
};

/**
 * A question's English help: one Literal/Logical pair for the stem, and one per
 * answer. Each pair is rendered directly under the Finnish it translates.
 */
export type TaxiExamQuestionHelp = {
  questionId: string;
  question: TaxiExamTranslation;
  options: ({ optionId: string } & TaxiExamTranslation)[];
};

export type TaxiExamDuplicateWarning = {
  questionId: string;
  matchQuestion: string;
  matchSetTitle: string;
  similarity: number;
  kind: "exact" | "possible";
};

export type TaxiExamSet = {
  id: string;
  title: string;
  difficulty: TaxiExamDifficulty;
  provider: TaxiExamProvider;
  model: string;
  questionCount: number;
  customPrompt: string;
  sourceSetId: string | null;
  status: TaxiExamSetStatus;
  duplicateWarnings: TaxiExamDuplicateWarning[];
  questions: TaxiExamQuestion[];
  createdAt: string;
  acceptedAt: string | null;
};

export type TaxiExamAnswer = {
  optionId?: TaxiExamOption["id"];
  checked: boolean;
  skipped?: boolean;
};

export type TaxiExamAttempt = {
  id: string;
  setId: string;
  status: TaxiExamAttemptStatus;
  timeLimitMinutes: number;
  currentQuestionIndex: number;
  answers: Record<string, TaxiExamAnswer>;
  startedAt: string;
  deadlineAt: string | null;
  pausedAt: string | null;
  remainingSeconds: number | null;
  finishedAt: string | null;
  correctCount: number | null;
};
