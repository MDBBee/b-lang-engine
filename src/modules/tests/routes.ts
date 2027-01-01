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

router.delete("/stream", requireAuth, (req: AuthRequest, res: Response) => {
  if (!cancelRun(req.user!.id)) {
    res.status(404).json({ error: "No test is being generated.", code: "NO_ACTIVE_RUN" })
    return
  }
  res.status(204).end()
})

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

router.get("/:id", requireAuth, async (req: AuthRequest, res: Response) => {
  const testId = req.params.id as string
  const userId = req.user!.id

  const result = await getTestWithQuestions(testId, userId)
  res.json(result)
})

router.patch("/:id/answers", requireAuth, async (req: AuthRequest, res: Response) => {
  const testId = req.params.id as string
  const userId = req.user!.id
  const input = saveAnswersSchema.parse(req.body)

  const result = await saveAnswers(testId, userId, input.answers)
  res.json(result)
})

router.post("/:id/retake", requireAuth, async (req: AuthRequest, res: Response) => {
  const result = await retakeTest(req.params.id as string, req.user!.id)
  res.json(result)
})

router.post(
  "/:id/regenerate-audio",
  requireAuth,
  rateLimitModelCalls(),
  async (req: AuthRequest, res: Response) => {
    const result = await regenerateTestAudio(req.params.id as string, req.user!.id)
    res.json(result)
  },
)

router.get("/", requireAuth, async (req: AuthRequest, res: Response) => {
  const userId = req.user!.id
  const query = historyQuerySchema.parse(req.query)
  const tests = await getUserTests(userId, query.lectureId)
  res.json({ tests })
})

router.post("/:id/complete", requireAuth, async (req: AuthRequest, res: Response) => {
  const testId = req.params.id as string
  const userId = req.user!.id

  const result = await completeTest(testId, userId)
  res.json(result)
})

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

router.post(
  "/:id/questions/:questionId/review",
  requireAuth,
  rateLimitModelCalls(),
  async (req: AuthRequest, res: Response) => {
    const result = await reviewQuestion(
      req.params.id as string,
      req.params.questionId as string,
      req.user!.id,
    )
    res.json(result)
  },
)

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

router.post("/:id/start-shared", requireAuth, async (req: AuthRequest, res: Response) => {
  res.json({ test: await startSharedTest(req.params.id as string, req.user!.id) })
})

const sharedSchema = z.object({ isDefault: z.boolean() })

router.patch("/:id/shared", requireAuth, requireAdmin, async (req: AuthRequest, res: Response) => {
  const { isDefault } = sharedSchema.parse(req.body)
  res.json({ test: await setTestShared(req.params.id as string, isDefault) })
})

export default router
