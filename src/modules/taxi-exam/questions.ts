export const TAXI_EXAM_SECTIONS = [
  { id: "passenger-assistance-safety", title: "Passenger assistance and safety", examQuestions: 15, minimumCorrect: 12 },
  { id: "special-passenger-needs", title: "Special needs of passenger groups", examQuestions: 15, minimumCorrect: 12 },
  { id: "customer-service", title: "Taxi customer-service situations", examQuestions: 10, minimumCorrect: 7 },
  { id: "driver-rights-obligations", title: "Driver rights and obligations", examQuestions: 10, minimumCorrect: 7 },
  { id: "transport-traffic-safety", title: "Transport and traffic safety factors", examQuestions: 10, minimumCorrect: 7 },
] as const;

export type TaxiExamSectionId = (typeof TAXI_EXAM_SECTIONS)[number]["id"];
export type TaxiExamDifficulty = "normal" | "hard";
export type TaxiExamProvider = "openrouter" | "ollama";
export type TaxiExamSetStatus = "draft" | "ready";
export type TaxiExamAttemptStatus = "in_progress" | "completed";

export type TaxiExamPiece = {
  finnish: string;
  baseForm: string;
  english: string;
  grammar: string;
  exampleFinnish: string;
  exampleEnglish: string;
};

export type TaxiExamOption = {
  id: "A" | "B" | "C" | "D";
  finnish: string;
  english: string;
  rationale: string;
  breakdown: TaxiExamPiece[];
};

export type TaxiExamQuestion = {
  id: string;
  topic: TaxiExamSectionId;
  learningObjective: string;
  finnish: string;
  english: string;
  questionBreakdown: TaxiExamPiece[];
  options: [TaxiExamOption, TaxiExamOption, TaxiExamOption, TaxiExamOption];
  correctOption: TaxiExamOption["id"];
  sourceTitle: string;
  sourceUrl: string;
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
  optionId: TaxiExamOption["id"];
  checked: boolean;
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
