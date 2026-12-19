import { z } from "zod"
import { zodResponseFormat } from "openai/helpers/zod"
import { and, or, eq } from "drizzle-orm"
import { db } from "../../../core/database/index.js"
import { taxiExamQuestionHelp, taxiExamSets } from "../../../core/database/schema.js"
import { taxiSetSharedWith } from "../../shares/access.js"
import { LLMClientFactory } from "../../../core/llm/factory.js"
import { apiKeyFor, isModelEnabledFor } from "../../../core/llm/catalogue.js"
import { generationModels } from "../../settings/service.js"
import { TaxiExamError } from "../errors.js"
import type { TaxiExamQuestion, TaxiExamQuestionHelp } from "../questions.js"

/**
 * Two translations per Finnish sentence, and nothing else.
 *
 * The shape this replaced asked for a phrase-by-phrase breakdown — up to twelve
 * pieces of six fields each for the stem and for all four answers. That cannot fit
 * in any sane token budget: every request died with the OpenAI SDK's
 * LengthFinishReasonError part-way through the JSON, so no question ever got help.
 * Ten short strings fit comfortably.
 */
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

/**
 * Ten short strings need a few hundred tokens. The headroom is for a model that
 * pads its JSON, not for a bigger answer — if a response ever hits this ceiling the
 * model is padding, not translating.
 */
const MAX_HELP_TOKENS = 1500

export async function getOrGenerateTaxiExamQuestionHelp(
  userId: string,
  setId: string,
  questionId: string,
) {
  const [set] = await db
    .select()
    .from(taxiExamSets)
    // A shared set is answerable, so its English help has to be reachable too.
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
  // A row written before the Literal/Logical shape has no translations to show, so it
  // is regenerated rather than returned empty. The old columns are left as they are.
  if (existingHelp?.questionTranslation && existingHelp.optionTranslations) {
    return helpRow(questionId, existingHelp)
  }

  // Which model translates. Two reasons this is not simply `set.model`:
  //
  //  - A locally generated set has no cloud model at all; a local runtime runs in the
  //    browser.
  //    That fallback used to be hardcoded to `openrouter/free`.
  //  - A set keeps whatever model made it, and that model may no longer be fit for
  //    this job. Translation needs a json_schema, and `openrouter/free` is baseline
  //    "failed" precisely because it cannot hold one. A set built with it would fail
  //    every help request for as long as it existed.
  //
  // So the set's own model is used only while it is still eligible for taxi-exam work,
  // and anything else falls back to a model the catalogue vouches for.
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
  const parsed = await generateQuestionHelp(question, model)
  const translations = { questionTranslation: parsed.question, optionTranslations: parsed.options }

  // A legacy row for this pair already exists, and the table has no unique key on
  // (set, question) — inserting again would leave two rows and findFirst could pick
  // either. So fill the row that is there, and only insert when there is none.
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

/** Shape a stored row into the API response, dropping the row's own bookkeeping. */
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

/**
 * One LLM call for a question's English learning help.
 *
 * Shared by the set path above and the bank path (`bank.service.ts#questionHelp`),
 * so both ask for the same shape and run the same completeness check.
 */
export async function generateQuestionHelp(
  question: TaxiExamQuestion,
  model: string,
): Promise<TaxiExamGeneratedHelp> {
  const operation = "taxi_exam.generate_question_help"
  const factory = LLMClientFactory.getInstance()
  const client = factory.getClient(await apiKeyFor(model))
  const messages = [
    {
      role: "system" as const,
      content: [
        "You translate Finnish into English for someone learning Finnish.",
        "For each Finnish sentence you are given, produce exactly two translations:",
        '- "literal": word for word, following the Finnish word order and keeping what the case',
        "  endings actually say, even where the English comes out clumsy. This is what shows the",
        "  learner how the sentence is built, so do not smooth it out.",
        '- "logical": the natural English a fluent speaker would use for the same meaning.',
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
