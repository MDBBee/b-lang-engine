import type { Response } from "express"
import type { AuthRequest } from "../../../core/auth/middleware.js"
import { z } from "zod"
import {
  generateTaxiExamSchema,
  taxiExamGenerationSelectionSchema,
  type GenerateTaxiExamInput,
} from "../validators/index.js"
import { streamGeneration } from "../services/orchestrator.service.js"
import { saveGeneratedQuestionsToBank } from "../services/bank-exam.service.js"
import { getRecentTaxiQuestions } from "../services/sets.service.js"
import { preparePlan, validateQuestion } from "../services/local-generation.service.js"
import { TaxiExamError, TaxiExamSourceEvidenceError } from "../errors.js"
import { LLM_PROVIDERS, LOCAL_LLM_PROVIDERS } from "../../../core/llm/models.js"
import { getModelsForTask, taxiExamModelRejection } from "../../../core/llm/catalogue.js"
import { TAXI_EXAM_SECTIONS } from "../questions.js"
import { getUserSettings } from "../../settings/service.js"
import { logDevelopmentEvent, logLine } from "../../../core/logging.js"
import { enqueueJob } from "../../../core/jobs/queue.js"
import { allocateSectionCounts, countPlannedQuestions } from "../services/allocation.service.js"

function plannedTotal(input: GenerateTaxiExamInput): number {
  return countPlannedQuestions(allocateSectionCounts(input.questionCount, input.sectionId))
}

function generationLabel(input: GenerateTaxiExamInput, total: number): string {
  const section =
    input.sectionId === "all"
      ? "all sections"
      : (TAXI_EXAM_SECTIONS.find((candidate) => candidate.id === input.sectionId)?.title ??
        input.sectionId)
  return `${total} question${total === 1 ? "" : "s"} — ${section}`
}

const localPlanRequestSchema = z.object({
  model: z.string().min(1).max(200),
  provider: z.enum(LOCAL_LLM_PROVIDERS).default("ollama"),
  questionCount: z.number().int().min(1).max(60).optional(),
  sectionId: taxiExamGenerationSelectionSchema.default("all"),
  difficulty: z.enum(["normal", "hard"]).optional(),
  customPrompt: z.string().max(1200).optional(),
})

export async function planLocal(req: AuthRequest, res: Response) {
  const startedAt = Date.now()
  const clientRequestId = req.get("x-client-request-id") ?? null
  const parsed = localPlanRequestSchema.safeParse(req.body)
  if (!parsed.success) {
    return res.status(400).json({
      error: parsed.error.issues[0]?.message ?? "Invalid local generation settings.",
      code: "VALIDATION_ERROR",
    })
  }

  const userId = req.user!.id
  try {
    const input = generateTaxiExamSchema.parse({
      questionCount: parsed.data.questionCount ?? 5,
      sectionId: parsed.data.sectionId,
      difficulty: parsed.data.difficulty ?? "normal",
      provider: parsed.data.provider,
      model: parsed.data.model,
      customPrompt: parsed.data.customPrompt ?? "",
    })
    const existingQuestions = await getRecentTaxiQuestions(userId)
    const plan = await preparePlan(input, existingQuestions)

    logDevelopmentEvent("taxi_exam.local_plan.completed", {
      clientRequestId,
      userId,
      model: input.model,
      sectionId: input.sectionId,
      questionCount: plan.totalQuestions,
      questionTasks: plan.batches.length,
      durationMs: Date.now() - startedAt,
    })

    return res.json({
      input,
      plan,
    })
  } catch (error) {
    logDevelopmentEvent("taxi_exam.local_plan.failed", {
      clientRequestId,
      durationMs: Date.now() - startedAt,
      error: error instanceof Error ? error.message : String(error),
    })
    if (error instanceof TaxiExamError) {
      return res.status(error.status).json({ error: error.message, code: error.code })
    }
    return res.status(400).json({
      error: error instanceof Error ? error.message : "Could not prepare local generation.",
      code: "INVALID_INPUT",
    })
  }
}

export async function appendLocalQuestion(req: AuthRequest, res: Response) {
  const parsed = z
    .object({
      difficulty: z.enum(["normal", "hard"]).default("normal"),
      sectionId: z.enum([
        "passenger-assistance-safety",
        "special-passenger-needs",
        "customer-service",
        "driver-rights-obligations",
        "transport-traffic-safety",
      ]),
      question: z.unknown(),
      customPrompt: z.string().max(1200).optional(),
    })
    .safeParse(req.body)

  if (!parsed.success) {
    return res.status(400).json({
      error: parsed.error.issues[0]?.message ?? "Invalid local question.",
      code: "VALIDATION_ERROR",
    })
  }

  try {
    const question = await validateQuestion(
      parsed.data.sectionId,
      parsed.data.customPrompt ?? "",
      parsed.data.question,
    )
    const saved = await saveGeneratedQuestionsToBank(req.user!.id, parsed.data.difficulty, [
      question,
    ])
    return res.json({
      question,
      saved: saved.savedCount > 0,
      skippedReason: saved.skipped[0]?.reason,
    })
  } catch (error) {
    if (error instanceof TaxiExamSourceEvidenceError) {
      return res.status(400).json({ error: error.message, code: "SOURCE_EVIDENCE_INVALID" })
    }
    if (error instanceof TaxiExamError) {
      return res.status(error.status).json({ error: error.message, code: error.code })
    }
    return res.status(400).json({
      error: error instanceof Error ? error.message : "Could not validate the local question.",
      code: "INVALID_QUESTION",
    })
  }
}

export async function getOptions(req: AuthRequest, res: Response) {
  const userId = req.user!.id
  const settings = await getUserSettings(userId)

  const models = await getModelsForTask("taxi-exam")
  res.json({
    providers: LLM_PROVIDERS,
    models: models.map((model) => ({
      value: model.value,
      label: model.label,
      provider: model.vendor,
      contextWindow: model.contextWindow,
    })),
    sections: TAXI_EXAM_SECTIONS,
    defaultProvider: settings.generateProvider,
    defaultModel: settings.generateModel,
  })
}

export async function generateQueued(req: AuthRequest, res: Response) {
  const clientRequestId = req.get("x-client-request-id") ?? undefined
  try {
    const validated = generateTaxiExamSchema.parse(req.body)
    const userId = req.user!.id

    if (validated.provider === "openrouter") {
      const rejection = await taxiExamModelRejection(validated.model)
      if (rejection) {
        return res.status(400).json({ error: rejection, code: "UNSUPPORTED_MODEL" })
      }
    }

    const total = plannedTotal(validated)

    const job = await enqueueJob(
      {
        userId,
        type: "taxi-generate",
        label: generationLabel(validated, total),
        total,
      },
      async ({ onProgress, signal }) => {
        const summary = await streamGeneration(userId, validated, null, {
          clientRequestId,
          signal,
          onEvent: (_type, data) => {
            const done = (data as { done?: number }).done
            if (typeof done === "number") onProgress(done)
          },
        })

        if (summary.questionCount === 0 && !summary.cancelled) {
          throw new TaxiExamError(
            summary.failures?.[0]?.message ?? "No questions could be generated.",
            502,
            "GENERATION_PRODUCED_NOTHING",
          )
        }

        return { ...summary, sectionId: validated.sectionId }
      },
    )

    logDevelopmentEvent("taxi_exam.generation.queued", {
      clientRequestId,
      userId,
      jobId: job.id,
      provider: validated.provider,
      model: validated.model,
      sectionId: validated.sectionId,
      total,
    })
    logLine(
      `[taxi-exam] generation.queued ${JSON.stringify({ clientRequestId, userId, jobId: job.id, total })}`,
    )

    return res.status(202).json({ jobId: job.id, total })
  } catch (error) {
    logDevelopmentEvent("taxi_exam.generation.queue_failed", {
      clientRequestId,
      error: error instanceof Error ? error.message : String(error),
    })
    if (error instanceof TaxiExamError) {
      return res.status(error.status).json({ error: error.message, code: error.code })
    }
    if (error instanceof z.ZodError) {
      return res.status(400).json({
        error: error.issues[0]?.message ?? "Invalid generation settings.",
        code: "VALIDATION_ERROR",
      })
    }
    return res.status(500).json({ error: "Could not queue the generation", code: "INTERNAL_ERROR" })
  }
}
