import { z } from "zod";
import { LLM_MODELS } from "../../core/llm/models.js";

const pieceSchema = z.object({
  finnish: z.string().min(1).max(300),
  baseForm: z.string().min(1).max(300),
  english: z.string().min(1).max(500),
  grammar: z.string().min(1).max(1200),
  exampleFinnish: z.string().min(1).max(300),
  exampleEnglish: z.string().min(1).max(500),
});

const optionSchema = z.object({
  id: z.enum(["A", "B", "C", "D"]),
  finnish: z.string().min(1).max(700),
  english: z.string().min(1).max(1000),
  rationale: z.string().min(1).max(1500),
  breakdown: z.array(pieceSchema).min(2).max(12),
});

export const taxiExamQuestionSchema = z.object({
  id: z.string().min(1).max(100),
  topic: z.enum([
    "passenger-assistance-safety",
    "special-passenger-needs",
    "customer-service",
    "driver-rights-obligations",
    "transport-traffic-safety",
  ]),
  learningObjective: z.string().min(1).max(300),
  finnish: z.string().min(1).max(1200),
  english: z.string().min(1).max(1600),
  questionBreakdown: z.array(pieceSchema).min(2).max(12),
  options: z.tuple([optionSchema, optionSchema, optionSchema, optionSchema]),
  correctOption: z.enum(["A", "B", "C", "D"]),
  sourceTitle: z.string().min(1).max(300),
  sourceUrl: z.string().url(),
}).superRefine((question, context) => {
  if (new Set(question.options.map((option) => option.id)).size !== 4) {
    context.addIssue({ code: "custom", message: "Each option must have a unique A–D label." });
  }
  if (new Set(question.options.map((option) => option.finnish.trim().toLocaleLowerCase())).size !== 4) {
    context.addIssue({ code: "custom", message: "Answer choices must be distinct." });
  }
});

const questionCountSchema = z.number().int().min(5).max(60).multipleOf(5);

export const generateTaxiExamSchema = z.object({
  questionCount: questionCountSchema,
  difficulty: z.enum(["normal", "hard"]),
  provider: z.enum(["openrouter", "ollama"]),
  model: z.string().min(1).max(200),
  customPrompt: z.string().max(1200).default(""),
}).superRefine((input, context) => {
  if (input.provider === "openrouter" && !LLM_MODELS.some((model) => model.value === input.model)) {
    context.addIssue({ code: "custom", path: ["model"], message: "Choose a supported OpenRouter model." });
  }
});

export const startTaxiExamAttemptSchema = z.object({
  timeLimitMinutes: z.number().int().min(0).max(60).default(0),
});

export const updateTaxiExamAttemptSchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("answer"),
    questionId: z.string().uuid(),
    optionId: z.enum(["A", "B", "C", "D"]),
    checked: z.boolean(),
    currentQuestionIndex: z.number().int().min(0).max(59),
  }),
  z.object({ action: z.literal("position"), currentQuestionIndex: z.number().int().min(0).max(59) }),
  z.object({ action: z.literal("pause") }),
  z.object({ action: z.literal("resume") }),
  z.object({ action: z.literal("finish") }),
]);

export type GenerateTaxiExamInput = z.infer<typeof generateTaxiExamSchema>;
export type StartTaxiExamAttemptInput = z.infer<typeof startTaxiExamAttemptSchema>;
export type UpdateTaxiExamAttemptInput = z.infer<typeof updateTaxiExamAttemptSchema>;
