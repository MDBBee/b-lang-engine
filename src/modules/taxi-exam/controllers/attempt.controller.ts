import type { Request, Response } from "express"
import type { AuthRequest } from "../../../core/auth/middleware.js"
import {
  startBankExamSchema,
  startTaxiExamAttemptSchema,
  updateTaxiExamAttemptSchema,
} from "../validators/index.js"
import { startTaxiExamAttempt, updateTaxiExamAttempt } from "../services/attempt.service.js"
import {
  createBankExam,
  getTaxiExamBankAvailability,
  getTaxiExamBankSections,
} from "../services/bank-exam.service.js"
import { getTaxiExamSet, getTaxiExamSets } from "../services/sets.service.js"
import { recordUsage } from "../../limits/service.js"

export async function listBankSections(_req: Request, res: Response) {
  res.json({ sections: await getTaxiExamBankAvailability() })
}

export async function listBankSummary(_req: Request, res: Response) {
  res.json({ sections: await getTaxiExamBankSections() })
}

/** GET /api/taxi-exam/sets - List the signed-in user's sets. */
export async function listSets(req: AuthRequest, res: Response) {
  res.json({ sets: await getTaxiExamSets(req.user!.id) })
}

/** GET /api/taxi-exam/sets/:id - Load one set with its latest attempt. */
export async function getSet(req: AuthRequest, res: Response) {
  const set = await getTaxiExamSet(req.params.id as string, req.user!.id)
  res.json({ set })
}

/** Build an exam of the requested shape from the approved bank questions. */
export async function startBankExam(req: AuthRequest, res: Response) {
  const input = startBankExamSchema.safeParse(req.body)
  if (!input.success) {
    return res.status(400).json({
      error: input.error.issues[0]?.message ?? "Invalid exam settings.",
      code: "VALIDATION_ERROR",
    })
  }
  const result = await createBankExam(req.user!.id, input.data)
  if (!result.ok) {
    return res.status(409).json({
      error: "The question bank does not hold enough approved questions for this exam.",
      code: "QUESTION_BANK_SHORT",
      shortfall: result.shortfall,
      requestedTotal: result.requestedTotal,
    })
  }
  // Charged only now: a shortfall above is not an exam, so it costs no allowance.
  await recordUsage(req.user!.id, "taxi-exam")

  res.status(201).json({
    setId: result.set.id,
    attempt: result.attempt,
    questionCount: result.set.questionCount,
  })
}

/**
 * POST /api/taxi-exam/sets/:id/start - Start attempt
 */
export async function startAttempt(req: AuthRequest, res: Response) {
  const setId = req.params.id as string
  const userId = req.user!.id
  const validated = startTaxiExamAttemptSchema.parse(req.body)

  const attempt = await startTaxiExamAttempt(setId, userId, validated.timeLimitMinutes)

  res.json({ attempt })
}

/**
 * PATCH /api/taxi-exam/attempts/:id - Update attempt (answer/timer/position/finish)
 */
export async function updateAttempt(req: AuthRequest, res: Response) {
  const attemptId = req.params.id as string
  const userId = req.user!.id
  const validated = updateTaxiExamAttemptSchema.parse(req.body)

  const updated = await updateTaxiExamAttempt(attemptId, userId, validated as any)

  res.json({ attempt: updated })
}
