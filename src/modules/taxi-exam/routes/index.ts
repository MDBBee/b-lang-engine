import { Router } from "express"
import { z } from "zod"
import { requireAdmin, requireAuth, type AuthRequest } from "../../../core/auth/middleware.js"
import { rateLimitModelCalls } from "../../../core/http/rate-limit.js"
import { enforceRoleLimit } from "../../limits/middleware.js"
import * as generation from "../controllers/generation.controller.js"
import * as attempt from "../controllers/attempt.controller.js"
import * as bank from "../controllers/bank.controller.js"
import { getOrGenerateTaxiExamQuestionHelp } from "../services/question-help.service.js"
import { ensureTaxiLecture, getTaxiLecture } from "../services/lecture.service.js"

const router = Router()

// Admin-only routes for generation and bank management
router.get("/options", requireAuth, requireAdmin, (req, res) => generation.getOptions(req, res))
router.get("/bank/questions", requireAuth, requireAdmin, (req, res) => bank.listQuestions(req, res))
router.post("/bank/questions", requireAuth, requireAdmin, (req, res) =>
  bank.createQuestion(req, res),
)
router.get("/bank/sources", requireAuth, requireAdmin, (req, res) => bank.listSources(req, res))
router.get("/bank/duplicates", requireAuth, requireAdmin, (req, res) =>
  bank.findDuplicates(req, res),
)
router.post("/bank/questions/generate", requireAuth, requireAdmin, (req, res) =>
  bank.generateQuestions(req, res),
)
// Literal paths before the ":id" routes below, or Express matches them as an id.
router.get("/bank/questions/pending-review", requireAuth, requireAdmin, (req, res) =>
  bank.listPendingReview(req, res),
)
router.post("/bank/questions/reviewed", requireAuth, requireAdmin, (req, res) =>
  bank.markManyReviewed(req, res),
)
router.get("/bank/questions/:id", requireAuth, requireAdmin, (req, res) =>
  bank.getQuestion(req, res),
)
router.get(
  "/bank/sections/:sectionId/questions/at/:position",
  requireAuth,
  requireAdmin,
  (req, res) => bank.getQuestionAt(req, res),
)
router.patch("/bank/questions/:id", requireAuth, requireAdmin, (req, res) =>
  bank.updateQuestion(req, res),
)
router.post("/bank/questions/:id/help", requireAuth, requireAdmin, (req, res) =>
  bank.questionHelp(req, res),
)
router.post("/bank/questions/:id/reviewed", requireAuth, requireAdmin, (req, res) =>
  bank.markReviewed(req, res),
)
router.delete("/bank/questions/:id", requireAuth, requireAdmin, (req, res) =>
  bank.deleteQuestion(req, res),
)
router.get("/bank/sections", requireAuth, (req, res) => attempt.listBankSections(req, res))
router.get("/bank/summary", requireAuth, requireAdmin, (req, res) =>
  attempt.listBankSummary(req, res),
)
// Queued generation: answers with a job id so the run survives navigation. The streaming
// "/generate" below is the previous behaviour, kept until this path is confirmed in use.
router.post("/generate/queue", requireAuth, requireAdmin, (req, res) =>
  generation.generateQueued(req, res),
)
router.post("/generate", requireAuth, requireAdmin, (req, res) => generation.generate(req, res))
router.post("/local/plan", requireAuth, requireAdmin, (req, res) => generation.planLocal(req, res))
router.post("/local/question", requireAuth, requireAdmin, (req, res) =>
  generation.appendLocalQuestion(req, res),
)

// Help endpoint - available to all authenticated users
router.post(
  "/sets/:setId/questions/:questionId/help",
  requireAuth,
  rateLimitModelCalls(),
  async (req: AuthRequest, res) => {
    const setId = z.uuid().safeParse(req.params.setId)
    const questionId = z.uuid().safeParse(req.params.questionId)
    if (!setId.success || !questionId.success) {
      return res.status(404).json({ error: "Question not found.", code: "NOT_FOUND" })
    }

    const help = await getOrGenerateTaxiExamQuestionHelp(req.user!.id, setId.data, questionId.data)
    res.json({ help })
  },
)

// Taxi exam lecture: one shared study lecture read by everyone, prepared by admins. The
// lesson itself is served, generated, edited and translated through the ordinary
// /lectures/:id/tutorial routes — this only resolves the single shared row and creates it.
router.get("/lecture", requireAuth, async (_req: AuthRequest, res) => {
  res.json(await getTaxiLecture())
})
router.post("/lecture", requireAuth, requireAdmin, async (req: AuthRequest, res) => {
  res.json(await ensureTaxiLecture(req.user!.id))
})

// Learner routes for attempts
router.post("/bank/exams", requireAuth, enforceRoleLimit("taxi-exam"), (req, res) =>
  attempt.startBankExam(req, res),
)
router.get("/sets", requireAuth, (req, res) => attempt.listSets(req, res))
router.get("/sets/:id", requireAuth, (req, res) => attempt.getSet(req, res))
router.post("/sets/:id/start", requireAuth, (req, res) => attempt.startAttempt(req, res))
router.patch("/attempts/:id", requireAuth, (req, res) => attempt.updateAttempt(req, res))

export default router
