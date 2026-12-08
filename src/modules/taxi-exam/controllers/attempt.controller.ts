import type { Request, Response } from "express"
import type { AuthRequest } from "../../../core/auth/middleware.js"
import {
  startBankExamSchema,
  startTaxiExamAttemptSchema,
  taxiExamSectionIdSchema,
  updateTaxiExamAttemptSchema,
} from "../validators/index.js"
import { startTaxiExamAttempt, updateTaxiExamAttempt } from "../services/attempt.service.js"
import {
  createBankExam,
  createBankSectionAttempt,
  getTaxiExamBankAvailability,
  getTaxiExamBankSections,
} from "../services/bank-exam.service.js"
import { getTaxiExamSet, getTaxiExamSets } from "../services/sets.service.js"

export class AttemptController {
  async listBankSections(_req: Request, res: Response) {
    res.json({ sections: await getTaxiExamBankAvailability() })
  }

  async listBankSummary(_req: Request, res: Response) {
    res.json({ sections: await getTaxiExamBankSections() })
  }

  /** GET /api/taxi-exam/sets - List the signed-in user's sets. */
  async listSets(req: AuthRequest, res: Response) {
    res.json({ sets: await getTaxiExamSets(req.user!.id) })
  }

  /** GET /api/taxi-exam/sets/:id - Load one set with its latest attempt. */
  async getSet(req: AuthRequest, res: Response) {
    const set = await getTaxiExamSet(req.params.id as string, req.user!.id)
    res.json({ set })
  }

  /** Build an exam of the requested shape from the approved bank questions. */
  async startBankExam(req: AuthRequest, res: Response) {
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
    res.status(201).json({
      setId: result.set.id,
      attempt: result.attempt,
      questionCount: result.set.questionCount,
    })
  }

  async startBankSection(req: AuthRequest, res: Response) {
    const sectionId = taxiExamSectionIdSchema.safeParse(req.params.sectionId)
    const input = startTaxiExamAttemptSchema.safeParse(req.body)
    if (!sectionId.success)
      return res
        .status(404)
        .json({ error: "Taxi exam section not found.", code: "SECTION_NOT_FOUND" })
    if (!input.success)
      return res.status(400).json({
        error: input.error.issues[0]?.message ?? "Invalid timer setting.",
        code: "VALIDATION_ERROR",
      })
    const result = await createBankSectionAttempt(
      sectionId.data,
      req.user!.id,
      input.data.timeLimitMinutes,
    )
    res.status(201).json({ setId: result.set.id, attempt: result.attempt })
  }

  /**
   * POST /api/taxi-exam/sets/:id/start - Start attempt
   */
  async startAttempt(req: AuthRequest, res: Response) {
    const setId = req.params.id as string
    const userId = req.user!.id
    const validated = startTaxiExamAttemptSchema.parse(req.body)

    const attempt = await startTaxiExamAttempt(setId, userId, validated.timeLimitMinutes)

    res.json({ attempt })
  }

  /**
   * PATCH /api/taxi-exam/attempts/:id - Update attempt (answer/timer/position/finish)
   */
  async updateAttempt(req: AuthRequest, res: Response) {
    const attemptId = req.params.id as string
    const userId = req.user!.id
    const validated = updateTaxiExamAttemptSchema.parse(req.body)

    const updated = await updateTaxiExamAttempt(attemptId, userId, validated as any)

    res.json({ attempt: updated })
  }
}
