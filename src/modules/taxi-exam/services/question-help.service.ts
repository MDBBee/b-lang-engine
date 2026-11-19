import { z } from "zod";
import { zodResponseFormat } from "openai/helpers/zod";
import { and, eq } from "drizzle-orm";
import { db } from "../../../core/database/index.js";
import { taxiExamQuestionHelp, taxiExamSets } from "../../../core/database/schema.js";
import { LLMClientFactory } from "../../../core/llm/factory.js";
import { apiKeyFor } from "../../../core/llm/catalogue.js";
import { TaxiExamError } from "../errors.js";
import type { TaxiExamQuestion } from "../questions.js";

const pieceSchema = z.object({
  finnish: z.string().min(1).max(300),
  baseForm: z.string().min(1).max(300),
  english: z.string().min(1).max(500),
  grammar: z.string().min(1).max(1200),
  exampleFinnish: z.string().min(1).max(300),
  exampleEnglish: z.string().min(1).max(500),
});

const questionHelpSchema = z.object({
  englishTranslation: z.string().min(1).max(1600),
  questionBreakdown: z.array(pieceSchema).min(2).max(12),
  optionBreakdowns: z.array(z.object({
    optionId: z.enum(["A", "B", "C", "D"]),
    english: z.string().min(1).max(1000),
    rationale: z.string().min(1).max(1500),
    breakdown: z.array(pieceSchema).min(2).max(12),
  })).length(4),
});

export type TaxiExamGeneratedHelp = z.infer<typeof questionHelpSchema>;

export async function getOrGenerateTaxiExamQuestionHelp(userId: string, setId: string, questionId: string) {
  const [set] = await db.select().from(taxiExamSets)
    .where(and(eq(taxiExamSets.id, setId), eq(taxiExamSets.userId, userId)))
    .limit(1);
  if (!set) throw new TaxiExamError("Taxi exam set not found.", 404, "SET_NOT_FOUND");

  const question = (set.questions as TaxiExamQuestion[]).find((item) => item.id === questionId);
  if (!question) throw new TaxiExamError("Question not found in this set.", 404, "QUESTION_NOT_FOUND");

  const whereHelp = and(eq(taxiExamQuestionHelp.setId, setId), eq(taxiExamQuestionHelp.questionId, questionId));
  const existingHelp = await db.query.taxiExamQuestionHelp.findFirst({ where: whereHelp });
  if (existingHelp) return existingHelp;

  // Local Ollama generation runs in the browser; use the free cloud model only if help is requested.
  const model = set.provider === "openrouter" ? set.model : "openrouter/free";
  const parsed = await generateQuestionHelp(question, model);

  const [savedHelp] = await db.insert(taxiExamQuestionHelp).values({
    setId,
    questionId,
    englishTranslation: parsed.englishTranslation,
    questionBreakdown: parsed.questionBreakdown,
    optionBreakdowns: parsed.optionBreakdowns,
  }).returning();
  return savedHelp;
}

/**
 * One LLM call for a question's English learning help.
 *
 * Shared by the set path above and the bank path (`TaxiExamBankService.questionHelp`),
 * so both ask for the same shape and run the same completeness check.
 */
export async function generateQuestionHelp(
  question: TaxiExamQuestion,
  model: string,
): Promise<TaxiExamGeneratedHelp> {
  const operation = "taxi_exam.generate_question_help";
  const factory = LLMClientFactory.getInstance();
  const client = factory.getClient(await apiKeyFor(model));
  const messages = [
    {
      role: "system" as const,
      content: "You provide concise, accurate English learning help for Finnish taxi-exam practice. Translate faithfully. Explain Finnish grammar accurately, and do not invent laws or facts.",
    },
    {
      role: "user" as const,
      content: `Create English help for this one question. Keep each grammar note concise and explain the Finnish phrase shown. Give a natural English translation and explain why each answer is correct or incorrect.\n\nLearning objective: ${question.learningObjective}\nQuestion: ${question.finnish}\nCorrect option: ${question.correctOption}\nOptions:\n${question.options.map((option) => `${option.id}: ${option.finnish}`).join("\n")}`,
    },
  ];
  factory.logRequest({ model, operation, messages, temperature: 0.2, maxTokens: 3000 });

  const startedAt = Date.now();
  const completion = await factory.executeWithRetry(
    () => client.chat.completions.parse({
      model,
      response_format: zodResponseFormat(questionHelpSchema, "taxi_exam_question_help"),
      temperature: 0.2,
      max_tokens: 3000,
      messages,
    }),
    { model, operation },
  );

  const choice = completion.choices[0];
  const parsed = choice?.message?.parsed;
  factory.logResponse({ model: completion.model, operation, success: !!parsed, duration: Date.now() - startedAt, tokensUsed: completion.usage?.total_tokens });
  if (!parsed) throw new Error("The model could not generate English help for this question.");
  const optionIds = parsed.optionBreakdowns.map((option) => option.optionId);
  if (new Set(optionIds).size !== 4 || question.options.some((option) => !optionIds.includes(option.id))) {
    throw new Error("The model returned incomplete answer help. Please try again.");
  }

  return parsed;
}
