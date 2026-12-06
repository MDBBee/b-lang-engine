import { Router } from "express";
import { z } from "zod";
import { requireAdmin, requireAuth, type AuthRequest } from "../../../core/auth/middleware.js";
import { rateLimitModelCalls } from "../../../core/http/rate-limit.js";
import { TaxiExamError } from "../errors.js";
import { GenerationController } from "../controllers/generation.controller.js";
import { AttemptController } from "../controllers/attempt.controller.js";
import { BankController } from "../controllers/bank.controller.js";
import { getOrGenerateTaxiExamQuestionHelp } from "../services/question-help.service.js";

const router = Router();
const generationController = new GenerationController();
const attemptController = new AttemptController();
const bankController = new BankController();

// Admin-only routes for generation and bank management
router.get("/options", requireAuth, requireAdmin, (req, res) => generationController.getOptions(req, res));
router.get("/bank/questions", requireAuth, requireAdmin, (req, res) => bankController.listQuestions(req, res));
router.post("/bank/questions", requireAuth, requireAdmin, (req, res) => bankController.createQuestion(req, res));
router.get("/bank/sources", requireAuth, requireAdmin, (req, res) => bankController.listSources(req, res));
router.get("/bank/duplicates", requireAuth, requireAdmin, (req, res) => bankController.findDuplicates(req, res));
router.post("/bank/questions/save", (_req, res) => res.status(410).json({ error: "Removed", code: "GONE" }));
router.post("/bank/questions/generate", requireAuth, requireAdmin, (req, res) => bankController.generateQuestions(req, res));
// Literal paths before the ":id" routes below, or Express matches them as an id.
router.get("/bank/questions/pending-review", requireAuth, requireAdmin, (req, res) => bankController.listPendingReview(req, res));
router.post("/bank/questions/reviewed", requireAuth, requireAdmin, (req, res) => bankController.markManyReviewed(req, res));
router.get("/bank/questions/:id", requireAuth, requireAdmin, (req, res) => bankController.getQuestion(req, res));
router.get("/bank/sections/:sectionId/questions/at/:position", requireAuth, requireAdmin, (req, res) => bankController.getQuestionAt(req, res));
router.patch("/bank/questions/:id", requireAuth, requireAdmin, (req, res) => bankController.updateQuestion(req, res));
router.post("/bank/questions/:id/help", requireAuth, requireAdmin, (req, res) => bankController.questionHelp(req, res));
router.post("/bank/questions/:id/reviewed", requireAuth, requireAdmin, (req, res) => bankController.markReviewed(req, res));
router.delete("/bank/questions/:id", requireAuth, requireAdmin, (req, res) => bankController.deleteQuestion(req, res));
router.get("/bank/sections", requireAuth, (req, res) => attemptController.listBankSections(req, res));
router.get("/bank/summary", requireAuth, requireAdmin, (req, res) => attemptController.listBankSummary(req, res));
// Queued generation: answers with a job id so the run survives navigation. The streaming
// "/generate" below is the previous behaviour, kept until this path is confirmed in use.
router.post("/generate/queue", requireAuth, requireAdmin, (req, res) => generationController.generateQueued(req, res));
router.post("/generate", requireAuth, requireAdmin, (req, res) => generationController.generate(req, res));
router.post("/local/plan", requireAuth, requireAdmin, (req, res) => generationController.planLocal(req, res));
router.post("/local/question", requireAuth, requireAdmin, (req, res) => generationController.appendLocalQuestion(req, res));

// Help endpoint - available to all authenticated users
router.post("/sets/:setId/questions/:questionId/help", requireAuth, rateLimitModelCalls(), async (req: AuthRequest, res) => {
  const setId = z.uuid().safeParse(req.params.setId);
  const questionId = z.uuid().safeParse(req.params.questionId);
  if (!setId.success || !questionId.success) {
    return res.status(404).json({ error: "Question not found.", code: "NOT_FOUND" });
  }

  try {
    const help = await getOrGenerateTaxiExamQuestionHelp(req.user!.id, setId.data, questionId.data);
    res.json({ help });
  } catch (error) {
    if (error instanceof TaxiExamError) {
      res.status(error.status).json({ error: error.message, code: error.code });
      return;
    }
    console.error("Generate taxi exam question help failed:", error);
    res.status(500).json({ error: "Could not generate English help for this question.", code: "INTERNAL_ERROR" });
  }
});

// Learner routes for attempts
router.post("/bank/sections/:sectionId/start", (_req, res) => res.status(410).json({ error: "Removed", code: "GONE" }));
router.post("/bank/exams", requireAuth, (req, res) => attemptController.startBankExam(req, res));
router.get("/sets", requireAuth, (req, res) => attemptController.listSets(req, res));
router.get("/sets/:id", requireAuth, (req, res) => attemptController.getSet(req, res));
router.post("/sets/:id/start", requireAuth, (req, res) => attemptController.startAttempt(req, res));
router.patch("/attempts/:id", requireAuth, (req, res) => attemptController.updateAttempt(req, res));

export default router;
