import { z } from "zod"
import { zodResponseFormat } from "openai/helpers/zod"
import { and, or, eq } from "drizzle-orm"
import { db } from "../../../core/database/index.js"
import { taxiExamQuestionHelp, taxiExamSets } from "../../../core/database/schema.js"
import { taxiSetSharedWith } from "../../shares/access.js"
import { LLMClientFactory } from "../../../core/llm/factory.js"
import { apiKeyFor, isModelEnabledFor } from "../../../core/llm/catalogue.js"
import { TRANSLATION_READINGS_RULE } from "../../../core/llm/test-prompts.js"
import { generationModels, thinkingFor } from "../../settings/service.js"
import type { ThinkingEffort } from "../../settings/service.js"
import { TaxiExamError } from "../errors.js"
import type { TaxiExamQuestion, TaxiExamQuestionHelp } from "../questions.js"

const translationFields = {
  literal: z.string().min(1).max(700),
  logical: z.string().min(1).max(700),
}

const questionHelpSchema = z.object({
  question: z.object(translationFields),
  options: z
    .array(
      z.object({
        optionId: z.enum(["A", "B", "C", "D"]),
        ...translationFields,
      }),
    )
    .length(4),
})

export type TaxiExamGeneratedHelp = z.infer<typeof questionHelpSchema>

const MAX_HELP_TOKENS = 1500

export async function getOrGenerateTaxiExamQuestionHelp(
  userId: string,
  setId: string,
  questionId: string,
) {
  const [set] = await db
    .select()
    .from(taxiExamSets)
    .where(
      and(
        eq(taxiExamSets.id, setId),
        or(eq(taxiExamSets.userId, userId), taxiSetSharedWith(userId, taxiExamSets.id)),
      ),
    )
    .limit(1)
  if (!set) throw new TaxiExamError("Taxi exam set not found.", 404, "SET_NOT_FOUND")

  const question = (set.questions as TaxiExamQuestion[]).find((item) => item.id === questionId)
  if (!question)
    throw new TaxiExamError("Question not found in this set.", 404, "QUESTION_NOT_FOUND")

  const whereHelp = and(
    eq(taxiExamQuestionHelp.setId, setId),
    eq(taxiExamQuestionHelp.questionId, questionId),
  )
  const existingHelp = await db.query.taxiExamQuestionHelp.findFirst({ where: whereHelp })
  if (existingHelp?.questionTranslation && existingHelp.optionTranslations) {
    return helpRow(questionId, existingHelp)
  }

  const preferred = set.provider === "openrouter" ? set.model : null
  let model = preferred && (await isModelEnabledFor(preferred, "taxi-exam")) ? preferred : null
  if (!model) {
    ;[model] = await generationModels(userId, "taxi-exam")
    if (!model) {
      throw new TaxiExamError(
        "No model in the catalogue can generate English help.",
        409,
        "NO_MODEL_AVAILABLE",
      )
    }
  }
  const parsed = await generateQuestionHelp(question, model, await thinkingFor(userId, "generate"))
  const translations = { questionTranslation: parsed.question, optionTranslations: parsed.options }

  const [savedHelp] = existingHelp
    ? await db
        .update(taxiExamQuestionHelp)
        .set(translations)
        .where(eq(taxiExamQuestionHelp.id, existingHelp.id))
        .returning()
    : await db
        .insert(taxiExamQuestionHelp)
        .values({ setId, questionId, ...translations })
        .returning()
  return helpRow(questionId, savedHelp)
}

function helpRow(
  questionId: string,
  row: { questionTranslation: unknown; optionTranslations: unknown },
): TaxiExamQuestionHelp {
  return {
    questionId,
    question: row.questionTranslation as TaxiExamQuestionHelp["question"],
    options: row.optionTranslations as TaxiExamQuestionHelp["options"],
  }
}

export async function generateQuestionHelp(
  question: TaxiExamQuestion,
  model: string,
  effort: ThinkingEffort,
): Promise<TaxiExamGeneratedHelp> {
  const operation = "taxi_exam.generate_question_help"
  const factory = LLMClientFactory.getInstance()
  const client = factory.getClient(await apiKeyFor(model))
  const messages = [
    {
      role: "system" as const,
      content: [
        "You translate Finnish into English for someone learning Finnish.",
        "For each Finnish sentence you are given:",
        "",
        TRANSLATION_READINGS_RULE,
        "",
        "Translate only. Do not explain grammar, do not add notes or commentary, do not mention",
        "the exam, and do not invent any law, rule or fact that is not in the sentence.",
      ].join("\n"),
    },
    {
      role: "user" as const,
      content: [
        "Translate the question and all four answers.",
        "",
        `Question: ${question.finnish}`,
        "Answers:",
        ...question.options.map((option) => `${option.id}: ${option.finnish}`),
      ].join("\n"),
    },
  ]
  factory.logRequest({ model, operation, messages, temperature: 0.2, maxTokens: MAX_HELP_TOKENS })

  const startedAt = Date.now()
  const completion = await factory.executeWithRetry(
    () =>
      client.chat.completions.parse({
        model,
        response_format: zodResponseFormat(questionHelpSchema, "taxi_exam_question_help"),
        temperature: 0.2,
        max_tokens: MAX_HELP_TOKENS,
        reasoning_effort: effort,
        messages,
      }),
    { model, operation },
  )

  const choice = completion.choices[0]
  const parsed = choice?.message?.parsed
  factory.logResponse({
    model: completion.model,
    operation,
    success: !!parsed,
    duration: Date.now() - startedAt,
    tokensUsed: completion.usage?.total_tokens,
  })
  if (!parsed) throw new Error("The model could not generate English help for this question.")
  const optionIds = parsed.options.map((option) => option.optionId)
  if (
    new Set(optionIds).size !== 4 ||
    question.options.some((option) => !optionIds.includes(option.id))
  ) {
    throw new Error("The model returned incomplete answer help. Please try again.")
  }

  return parsed
}
