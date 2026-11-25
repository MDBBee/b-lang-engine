import { z } from "zod";
import { MAX_ALL_SECTION_QUESTIONS } from "../questions.js";

/**
 * The two translations shown under a Finnish sentence: `literal` word for word,
 * `logical` in natural English. Must be here as well as on the type, or an edit
 * would silently strip it — `updateQuestion` writes `parsed.data`, and zod drops
 * keys its schema does not name.
 */
export const taxiExamTranslationSchema = z.object({
  literal: z.string().min(1).max(700),
  logical: z.string().min(1).max(700),
});

/**
 * What generation asks the model for: the Finnish option and why it is right or
 * wrong. English help and phrase breakdowns are produced on demand by
 * question-help.service.ts, so they are not generated inline any more.
 */
export const taxiExamOptionSchema = z.object({
  id: z.enum(["A", "B", "C", "D"]),
  finnish: z.string().min(1).max(700),
  rationale: z.string().min(1).max(1000),
});

/**
 * A stored option may additionally carry help generated later.
 *
 * `rationale` stays Finnish (it is generated with the question and reviewed by an
 * admin); `englishRationale` is the English explanation produced by the on-demand help
 * and is kept separate so neither overwrites the other.
 */
export const taxiExamSavedOptionSchema = taxiExamOptionSchema.extend({
  translation: taxiExamTranslationSchema.optional(),
});

const sourceTypeSchema = z.enum(["law", "regulation", "supporting_not_law", "official_guidance", "general_knowledge"]);

/**
 * Nullable with a portable JSON Schema export. `z.string().nullable()` would
 * emit `"type": ["string","null"]`, which some MCP clients (e.g. OpenAPI 3.0
 * / Gemini function-declaration dialects) refuse or drop. `z.union([_, z.null()])`
 * emits `anyOf` branches with a single `type` each — same runtime contract,
 * portable schema.
 */
const nullable = <T extends z.ZodTypeAny>(schema: T) => z.union([schema, z.null()]);

export const taxiExamQuestionSourceReferenceSchema = z.object({
  type: z.enum(["corpus", "official_external", "general_knowledge"]),
  sourceType: nullable(sourceTypeSchema),
  path: nullable(z.string().max(300)),
  title: z.string().min(1).max(300),
  url: nullable(z.string()),
  /** A short supporting statement: a faithful paraphrase is fine. */
  quote: z.string().min(1).max(300),
  versionDate: nullable(z.string().max(40)),
  effectiveFrom: nullable(z.string().max(80)),
});

export const generatedTaxiExamQuestionSchema = z.object({
  learningObjective: z.string().min(1).max(300),
  finnish: z.string().min(1).max(1200),
  options: z.array(taxiExamOptionSchema).length(4),
  correctOption: z.enum(["A", "B", "C", "D"]),
  sourceReferences: z.array(taxiExamQuestionSourceReferenceSchema).min(1).max(4),
}).superRefine((question, context) => {
  if (new Set(question.options.map((option) => option.id)).size !== 4) {
    context.addIssue({ code: "custom", message: "Each option must have a unique A–D label." });
  }
  if (new Set(question.options.map((option) => option.finnish.trim().toLocaleLowerCase())).size !== 4) {
    context.addIssue({ code: "custom", message: "Answer choices must be distinct." });
  }
});

export const taxiExamGeneratedResponseSchema = z.object({
  questions: z.array(generatedTaxiExamQuestionSchema),
  sourceGap: z.object({
    topic: z.string().min(1).max(300),
    missing: z.string().min(1).max(1000),
  }).nullable(),
});

export const taxiExamSectionIdSchema = z.enum([
  "passenger-assistance-safety",
  "special-passenger-needs",
  "customer-service",
  "driver-rights-obligations",
  "transport-traffic-safety",
]);

const taxiExamSavedSourceSchema = z.object({
  type: z.enum(["corpus", "official_external", "general_knowledge"]),
  sourceType: sourceTypeSchema.optional(),
  path: z.string().nullable(),
  title: z.string().min(1).max(300),
  url: z.string().nullable(),
  quote: z.string().max(300),
  /** The corpus passage that verifyEvidence matched, for admin review. */
  supportingPassage: z.string().max(1400).nullable().optional(),
  versionDate: z.string().max(40).nullable(),
  lastAmendments: z.string().nullable().optional(),
  effectiveFrom: z.string().max(80).nullable(),
});

export const taxiExamSavedQuestionSchema = z.object({
  id: z.string().uuid(),
  topic: taxiExamSectionIdSchema,
  learningObjective: z.string().min(1).max(300),
  finnish: z.string().min(1).max(1200),
  translation: taxiExamTranslationSchema.optional(),
  options: z.array(taxiExamSavedOptionSchema).length(4),
  correctOption: z.enum(["A", "B", "C", "D"]),
  sourceTitle: z.string().min(1).max(300),
  sourceUrl: z.string().nullable(),
  sources: z.array(taxiExamSavedSourceSchema).min(1).max(4),
  needsReview: z.boolean().optional(),
  similarTo: z.object({ questionId: z.string(), similarity: z.number() }).optional(),
}).superRefine((question, context) => {
  if (new Set(question.options.map((option) => option.id)).size !== 4) {
    context.addIssue({ code: "custom", message: "Each option must have a unique A–D label." });
  }
  if (new Set(question.options.map((option) => option.finnish.trim().toLocaleLowerCase())).size !== 4) {
    context.addIssue({ code: "custom", message: "Answer choices must be distinct." });
  }
  const primarySource = question.sources[0];
  if (primarySource && question.sourceTitle !== primarySource.title) {
    context.addIssue({ code: "custom", path: ["sourceTitle"], message: "The question source title must match its primary source." });
  }
  if (primarySource && question.sourceUrl !== primarySource.url) {
    context.addIssue({ code: "custom", path: ["sourceUrl"], message: "The question source URL must match its primary source." });
  }
});

export const saveTaxiExamQuestionsSchema = z.object({
  difficulty: z.enum(["normal", "hard"]),
  questions: z.array(taxiExamSavedQuestionSchema).min(1).max(60),
}).superRefine(({ questions }, context) => {
  const seenIds = new Set<string>();
  questions.forEach((question, index) => {
    if (seenIds.has(question.id)) {
      context.addIssue({ code: "custom", path: ["questions", index, "id"], message: "Question IDs must be unique in a save batch." });
    }
    seenIds.add(question.id);
  });
});

export const taxiExamGenerationSelectionSchema = z.union([
  z.literal("all"),
  taxiExamSectionIdSchema,
]);

export const taxiExamQuestionSchema = generatedTaxiExamQuestionSchema.extend({
  id: z.string().min(1).max(100),
  topic: taxiExamSectionIdSchema,
  sourceTitle: z.string().min(1).max(300),
  sourceUrl: z.string().url().nullable(),
});

const questionCountSchema = z.number().int().min(1).max(60);

export const generateTaxiExamSchema = z.object({
  questionCount: questionCountSchema,
  sectionId: taxiExamGenerationSelectionSchema.default("all"),
  difficulty: z.enum(["normal", "hard"]),
  provider: z.enum(["openrouter", "ollama"]),
  model: z.string().min(1).max(200),
  customPrompt: z.string().max(1200).default(""),
}).superRefine((input, context) => {
  if (input.sectionId === "all" && input.questionCount > MAX_ALL_SECTION_QUESTIONS) {
    context.addIssue({
      code: "custom",
      path: ["questionCount"],
      message: `All sections supports up to ${MAX_ALL_SECTION_QUESTIONS} questions per section.`,
    });
  }
  // Whether the cloud model is enabled for taxi-exam is policy, not shape: it needs a
  // catalogue query, which a synchronous refine cannot do. The controller checks it.
});

export const startTaxiExamAttemptSchema = z.object({
  timeLimitMinutes: z.number().int().min(0).max(60).default(0),
});

export const startBankExamSchema = z.object({
  totalQuestions: z.number().int().min(1).max(60),
  sectionCounts: z.object({
    "passenger-assistance-safety": z.number().int().min(0).max(60),
    "special-passenger-needs": z.number().int().min(0).max(60),
    "customer-service": z.number().int().min(0).max(60),
    "driver-rights-obligations": z.number().int().min(0).max(60),
    "transport-traffic-safety": z.number().int().min(0).max(60),
  }).partial().optional(),
  difficulty: z.enum(["any", "normal", "hard"]).default("any"),
  timeLimitMinutes: z.number().int().min(0).max(60).default(45),
  allowPartial: z.boolean().default(false),
}).superRefine((input, context) => {
  if (!input.sectionCounts) return;
  const total = Object.values(input.sectionCounts).reduce((sum, count) => sum + count, 0);
  if (total !== input.totalQuestions) {
    context.addIssue({
      code: "custom",
      path: ["sectionCounts"],
      message: `Section counts add up to ${total}, but the exam asks for ${input.totalQuestions}.`,
    });
  }
});

export const updateTaxiExamAttemptSchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("answer"),
    questionId: z.string().uuid(),
    optionId: z.enum(["A", "B", "C", "D"]),
    checked: z.boolean(),
    currentQuestionIndex: z.number().int().min(0).max(59),
  }),
  z.object({
    action: z.literal("skip"),
    questionId: z.string().uuid(),
    skipped: z.boolean(),
    currentQuestionIndex: z.number().int().min(0).max(59),
  }),
  z.object({ action: z.literal("position"), currentQuestionIndex: z.number().int().min(0).max(59) }),
  z.object({ action: z.literal("pause") }),
  z.object({ action: z.literal("resume") }),
  z.object({ action: z.literal("remove_timer") }),
  z.object({ action: z.literal("finish") }),
]);

export type GenerateTaxiExamInput = z.infer<typeof generateTaxiExamSchema>;
export type StartTaxiExamAttemptInput = z.infer<typeof startTaxiExamAttemptSchema>;
export type UpdateTaxiExamAttemptInput = z.infer<typeof updateTaxiExamAttemptSchema>;

export const bankQuestionListQuerySchema = z.object({
  sectionId: taxiExamSectionIdSchema,
  difficulty: z.enum(["normal", "hard"]).optional(),
  /** Bounded reads. Omitted means the whole section, which the admin UI paginates itself. */
  limit: z.coerce.number().int().min(1).max(100).optional(),
  offset: z.coerce.number().int().min(0).optional(),
});

/** The review queue: how many are pending, and the first `limit` of them. */
export const bankPendingReviewQuerySchema = z.object({
  sectionId: taxiExamSectionIdSchema.optional(),
  limit: z.coerce.number().int().min(1).max(50).default(25),
});

/** Clearing a generated batch in one action rather than one call per question. */
export const bankMarkManyReviewedSchema = z.object({
  questionIds: z.array(z.string().uuid()).min(1).max(50),
});

/**
 * Fields an admin may change on a question already in the bank.
 *
 * The section, the id and the cited sources stay fixed: an edit corrects the
 * wording, it does not re-ground the question on different law.
 */
export const updateBankQuestionSchema = z.object({
  difficulty: z.enum(["normal", "hard"]).optional(),
  learningObjective: z.string().min(1).max(300).optional(),
  finnish: z.string().min(1).max(1200).optional(),
  options: z.array(taxiExamOptionSchema).length(4).optional(),
  correctOption: z.enum(["A", "B", "C", "D"]).optional(),
  needsReview: z.boolean().optional(),
}).refine((input) => Object.values(input).some((value) => value !== undefined), {
  message: "An edit must change at least one field.",
});

export const generateBankQuestionsSchema = z.object({
  sectionId: taxiExamSectionIdSchema,
  difficulty: z.enum(["normal", "hard"]),
  count: z.number().int().min(1).max(10),
  // Optional, with no hardcoded fallback: a constant here would outlive the catalogue
  // row it names. Left out, generateQuestions resolves the caller's generation setting.
  // Model policy is checked there too, since a synchronous refine cannot query the
  // catalogue.
  model: z.string().min(1).max(200).optional(),
});

export const bankSourcesQuerySchema = z.object({
  sectionId: taxiExamSectionIdSchema,
  focus: z.string().max(200).optional(),
});

/** An agent-written question; the shape the generator produces, checked against the corpus on save. */
export const createBankQuestionSchema = z.object({
  sectionId: taxiExamSectionIdSchema,
  difficulty: z.enum(["normal", "hard"]),
  question: generatedTaxiExamQuestionSchema,
});

export type BankQuestionListQuery = z.infer<typeof bankQuestionListQuerySchema>;
export type BankPendingReviewQuery = z.infer<typeof bankPendingReviewQuerySchema>;
export type BankMarkManyReviewedInput = z.infer<typeof bankMarkManyReviewedSchema>;
export type UpdateBankQuestionInput = z.infer<typeof updateBankQuestionSchema>;
export type GenerateBankQuestionsInput = z.infer<typeof generateBankQuestionsSchema>;
