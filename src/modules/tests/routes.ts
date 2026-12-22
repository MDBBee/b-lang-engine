import { Router } from "express"
import type { Response } from "express"
import { z } from "zod"
import { requireAdmin, requireAuth, type AuthRequest } from "../../core/auth/middleware.js"
import { rateLimitModelCalls } from "../../core/http/rate-limit.js"
import { streamTestGeneration } from "./generation-stream.js"
import { cancelRun } from "./generation-runs.js"
import {
  createTestSchema,
  saveAnswersSchema,
  historyQuerySchema,
  updateTestQuestionSchema,
  questionAudioSchema,
} from "./validation.js"
import { generateTest } from "./generation.service.js"
import {
  getTestWithQuestions,
  saveAnswers,
  regenerateTestAudio,
  retakeTest,
  retryTestQuestion,
  updateTestQuestion,
  getUserTests,
  questionAudio,
} from "./sessions.service.js"
import { reviewQuestion, translateFeedback } from "./review.service.js"
import { startSharedTest, setTestShared } from "./sharing.service.js"
import { enforceRoleLimit } from "../limits/middleware.js"
import { completeTest, evaluateTestStream } from "./completion.service.js"

const router = Router()

// POST /api/tests/stream - Generate a test, reporting progress over SSE
router.post(
  "/stream",
  requireAuth,
  rateLimitModelCalls(),
  enforceRoleLimit("test"),
  async (req: AuthRequest, res: Response) => {
    const input = createTestSchema.parse(req.body)
    await streamTestGeneration(req.user!.id, input, res)
  },
)

// DELETE /api/tests/stream - Stop the run this student has in flight
router.delete("/stream", requireAuth, (req: AuthRequest, res: Response) => {
  if (!cancelRun(req.user!.id)) {
    res.status(404).json({ error: "No test is being generated.", code: "NO_ACTIVE_RUN" })
    return
  }
  res.status(204).end()
})

// POST /api/tests - Generate a new test
router.post(
  "/",
  requireAuth,
  rateLimitModelCalls(),
  enforceRoleLimit("test"),
  async (req: AuthRequest, res: Response) => {
    const input = createTestSchema.parse(req.body)
    const userId = req.user!.id

    const result = await generateTest(userId, input)

    res.json(result)
  },
)

// GET /api/tests/:id - Get test with questions
router.get("/:id", requireAuth, async (req: AuthRequest, res: Response) => {
  const testId = req.params.id as string
  const userId = req.user!.id

  const result = await getTestWithQuestions(testId, userId)
  res.json(result)
})

// PATCH /api/tests/:id/answers - Save answers
router.patch("/:id/answers", requireAuth, async (req: AuthRequest, res: Response) => {
  const testId = req.params.id as string
  const userId = req.user!.id
  const input = saveAnswersSchema.parse(req.body)

  const result = await saveAnswers(testId, userId, input.answers)
  res.json(result)
})

// POST /api/tests/:id/retake - Reset a test session and all of its answers/reviews
router.post("/:id/retake", requireAuth, async (req: AuthRequest, res: Response) => {
  const result = await retakeTest(req.params.id as string, req.user!.id)
  res.json(result)
})

/**
 * POST /api/tests/:id/regenerate-audio - Throw away this test's recordings and make them
 * again.
 *
 * Its own route rather than a flag on `/retake`: retake sends no body today, and this one
 * spends real CPU or a real bill, so it carries the model-call rate limit the other
 * synthesis routes carry. Retaking without it stays free.
 */
router.post(
  "/:id/regenerate-audio",
  requireAuth,
  rateLimitModelCalls(),
  async (req: AuthRequest, res: Response) => {
    const result = await regenerateTestAudio(req.params.id as string, req.user!.id)
    res.json(result)
  },
)

// GET /api/tests - Get all user tests (optionally filtered by lectureId)
router.get("/", requireAuth, async (req: AuthRequest, res: Response) => {
  const userId = req.user!.id
  const query = historyQuerySchema.parse(req.query)
  const tests = await getUserTests(userId, query.lectureId)
  res.json({ tests })
})

// POST /api/tests/:id/complete - Auto-score and mark test as completed
router.post("/:id/complete", requireAuth, async (req: AuthRequest, res: Response) => {
  const testId = req.params.id as string
  const userId = req.user!.id

  const result = await completeTest(testId, userId)
  res.json(result)
})

// POST /api/tests/:id/evaluate-stream - SSE streaming evaluation for open_ended questions
router.post(
  "/:id/evaluate-stream",
  requireAuth,
  rateLimitModelCalls(),
  async (req: AuthRequest, res: Response) => {
    const testId = req.params.id as string
    const userId = req.user!.id

    await evaluateTestStream(testId, userId, res)
  },
)

// PATCH /api/tests/:id/questions/:questionId - Correct a question in your own test
router.patch("/:id/questions/:questionId", requireAuth, async (req: AuthRequest, res: Response) => {
  const testId = req.params.id as string
  const questionId = req.params.questionId as string
  const userId = req.user!.id
  const changes = updateTestQuestionSchema.parse(req.body)

  const result = await updateTestQuestion(
    testId,
    questionId,
    userId,
    changes,
    req.user!.role === "admin",
  )
  res.json(result)
})

// POST /api/tests/:id/questions/:questionId/retry - Clear one answer and its review
router.post(
  "/:id/questions/:questionId/retry",
  requireAuth,
  rateLimitModelCalls(),
  async (req: AuthRequest, res: Response) => {
    const result = await retryTestQuestion(
      req.params.id as string,
      req.params.questionId as string,
      req.user!.id,
    )
    res.json(result)
  },
)

// POST /api/tests/:id/questions/:questionId/review - Review one answer mid-test
router.post(
  "/:id/questions/:questionId/review",
  requireAuth,
  async (req: AuthRequest, res: Response) => {
    const result = await reviewQuestion(
      req.params.id as string,
      req.params.questionId as string,
      req.user!.id,
    )
    res.json(result)
  },
)

// POST /api/tests/:id/questions/:questionId/audio - Finnish audio for a listening question
// POST, not GET: a cache miss spends about ten seconds of CPU synthesising the script.
router.post(
  "/:id/questions/:questionId/audio",
  requireAuth,
  rateLimitModelCalls(),
  async (req: AuthRequest, res: Response) => {
    const { paragraph } = questionAudioSchema.parse(req.body ?? {})
    const result = await questionAudio(
      req.params.id as string,
      req.params.questionId as string,
      req.user!.id,
      paragraph,
    )
    res.json(result)
  },
)

// POST /api/tests/:id/questions/:questionId/feedback-translation - English of one review
router.post(
  "/:id/questions/:questionId/feedback-translation",
  requireAuth,
  rateLimitModelCalls(),
  async (req: AuthRequest, res: Response) => {
    const result = await translateFeedback(
      req.params.id as string,
      req.params.questionId as string,
      req.user!.id,
    )
    res.json(result)
  },
)

// POST /api/tests/:id/start-shared - take an admin template as your own copy
router.post("/:id/start-shared", requireAuth, async (req: AuthRequest, res: Response) => {
  res.json({ test: await startSharedTest(req.params.id as string, req.user!.id) })
})

// PATCH /api/tests/:id/shared - admin only: share this test with every user, or stop
const sharedSchema = z.object({ isDefault: z.boolean() })

router.patch("/:id/shared", requireAuth, requireAdmin, async (req: AuthRequest, res: Response) => {
  const { isDefault } = sharedSchema.parse(req.body)
  res.json({ test: await setTestShared(req.params.id as string, isDefault) })
})

export default router
