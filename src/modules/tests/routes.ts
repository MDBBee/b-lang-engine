import { Router } from "express"
import type { NextFunction, Response } from "express"
import { requireAuth, type AuthRequest } from "../../core/auth/middleware.js"
import {
  createTestSchema,
  saveAnswersSchema,
  historyQuerySchema,
  updateTestQuestionSchema,
} from "./validation.js"
import {
  generateTest,
  getTestWithQuestions,
  saveAnswers,
  retakeTest,
  retryTestQuestion,
  updateTestQuestion,
  reviewQuestion,
  translateFeedback,
  getUserTests,
  completeTest,
  evaluateTestStream,
  questionAudio,
  TestError,
} from "./service.js"

const router = Router()

// POST /api/tests - Generate a new test
router.post("/", requireAuth, async (req: AuthRequest, res: Response) => {
  try {
    const input = createTestSchema.parse(req.body)
    const userId = req.user!.id

    const result = await generateTest(
      userId,
      input.lectureId,
      input.subtest,
      input.level,
      input.questionCount,
      input.nameSuffix,
    )

    res.json(result)
  } catch (error) {
    if (error instanceof TestError) {
      res.status(error.status).json({
        error: error.message,
        code: error.code,
      })
    } else if (error instanceof Error && error.name === "ZodError") {
      const zodError = error as any
      res.status(400).json({
        error: zodError.issues?.[0]?.message || "Validation failed",
        code: "VALIDATION_ERROR",
      })
    } else {
      console.error("Test generation error:", error)
      res.status(500).json({
        error: "Internal server error",
        code: "INTERNAL_ERROR",
      })
    }
  }
})

// GET /api/tests/:id - Get test with questions
router.get("/:id", requireAuth, async (req: AuthRequest, res: Response) => {
  try {
    const testId = req.params.id as string
    const userId = req.user!.id

    const result = await getTestWithQuestions(testId, userId)
    res.json(result)
  } catch (error) {
    if (error instanceof TestError) {
      res.status(error.status).json({
        error: error.message,
        code: error.code,
      })
    } else {
      console.error("Get test error:", error)
      res.status(500).json({
        error: "Internal server error",
        code: "INTERNAL_ERROR",
      })
    }
  }
})

// PATCH /api/tests/:id/answers - Save answers
router.patch("/:id/answers", requireAuth, async (req: AuthRequest, res: Response) => {
  try {
    const testId = req.params.id as string
    const userId = req.user!.id
    const input = saveAnswersSchema.parse(req.body)

    const result = await saveAnswers(testId, userId, input.answers)
    res.json(result)
  } catch (error) {
    if (error instanceof TestError) {
      res.status(error.status).json({
        error: error.message,
        code: error.code,
      })
    } else if (error instanceof Error && error.name === "ZodError") {
      const zodError = error as any
      res.status(400).json({
        error: zodError.issues?.[0]?.message || "Validation failed",
        code: "VALIDATION_ERROR",
      })
    } else {
      console.error("Save answers error:", error)
      res.status(500).json({
        error: "Internal server error",
        code: "INTERNAL_ERROR",
      })
    }
  }
})

// POST /api/tests/:id/retake - Reset a test session and all of its answers/reviews
router.post("/:id/retake", requireAuth, async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const result = await retakeTest(req.params.id as string, req.user!.id)
    res.json(result)
  } catch (error) {
    next(error)
  }
})

// GET /api/tests - Get all user tests (optionally filtered by lectureId)
router.get("/", requireAuth, async (req: AuthRequest, res: Response) => {
  try {
    const userId = req.user!.id
    const query = historyQuerySchema.parse(req.query)
    const tests = await getUserTests(userId, query.lectureId)
    res.json({ tests })
  } catch (error) {
    if (error instanceof Error && error.name === "ZodError") {
      const zodError = error as any
      res.status(400).json({
        error: zodError.issues?.[0]?.message || "Validation failed",
        code: "VALIDATION_ERROR",
      })
    } else {
      console.error("Get user tests error:", error)
      res.status(500).json({
        error: "Internal server error",
        code: "INTERNAL_ERROR",
      })
    }
  }
})

// POST /api/tests/:id/complete - Auto-score and mark test as completed
router.post("/:id/complete", requireAuth, async (req: AuthRequest, res: Response) => {
  try {
    const testId = req.params.id as string
    const userId = req.user!.id

    const result = await completeTest(testId, userId)
    res.json(result)
  } catch (error) {
    if (error instanceof TestError) {
      res.status(error.status).json({
        error: error.message,
        code: error.code,
      })
    } else {
      console.error("Complete test error:", error)
      res.status(500).json({
        error: "Internal server error",
        code: "INTERNAL_ERROR",
      })
    }
  }
})

// POST /api/tests/:id/evaluate-stream - SSE streaming evaluation for open_ended questions
router.post("/:id/evaluate-stream", requireAuth, async (req: AuthRequest, res: Response) => {
  try {
    const testId = req.params.id as string
    const userId = req.user!.id

    await evaluateTestStream(testId, userId, res)
  } catch (error) {
    if (error instanceof TestError) {
      res.status(error.status).json({
        error: error.message,
        code: error.code,
      })
    } else if (!res.headersSent) {
      console.error("Evaluate test error:", error)
      res.status(500).json({
        error: "Internal server error",
        code: "INTERNAL_ERROR",
      })
    }
  }
})

// PATCH /api/tests/:id/questions/:questionId - Correct a question in your own test
router.patch(
  "/:id/questions/:questionId",
  requireAuth,
  async (req: AuthRequest, res: Response) => {
    try {
      const testId = req.params.id as string
      const questionId = req.params.questionId as string
      const userId = req.user!.id
      const changes = updateTestQuestionSchema.parse(req.body)

      const result = await updateTestQuestion(testId, questionId, userId, changes)
      res.json(result)
    } catch (error) {
      if (error instanceof TestError) {
        res.status(error.status).json({
          error: error.message,
          code: error.code,
        })
      } else if (error instanceof Error && error.name === "ZodError") {
        const zodError = error as any
        res.status(400).json({
          error: zodError.issues?.[0]?.message || "Validation failed",
          code: "VALIDATION_ERROR",
        })
      } else {
        console.error("Update test question error:", error)
        res.status(500).json({
          error: "Internal server error",
          code: "INTERNAL_ERROR",
        })
      }
    }
  }
)

// POST /api/tests/:id/questions/:questionId/retry - Clear one answer and its review
router.post(
  "/:id/questions/:questionId/retry",
  requireAuth,
  async (req: AuthRequest, res: Response, next: NextFunction) => {
    try {
      const result = await retryTestQuestion(
        req.params.id as string,
        req.params.questionId as string,
        req.user!.id,
      )
      res.json(result)
    } catch (error) {
      next(error)
    }
  },
)

// POST /api/tests/:id/questions/:questionId/review - Review one answer mid-test
router.post(
  "/:id/questions/:questionId/review",
  requireAuth,
  async (req: AuthRequest, res: Response, next: NextFunction) => {
    try {
      const result = await reviewQuestion(
        req.params.id as string,
        req.params.questionId as string,
        req.user!.id,
      )
      res.json(result)
    } catch (error) {
      next(error)
    }
  },
)

// POST /api/tests/:id/questions/:questionId/audio - Finnish audio for a listening question
// POST, not GET: a cache miss spends about ten seconds of CPU synthesising the script.
router.post(
  "/:id/questions/:questionId/audio",
  requireAuth,
  async (req: AuthRequest, res: Response, next: NextFunction) => {
    try {
      const result = await questionAudio(
        req.params.id as string,
        req.params.questionId as string,
        req.user!.id,
      )
      res.json(result)
    } catch (error) {
      next(error)
    }
  },
)

// POST /api/tests/:id/questions/:questionId/feedback-translation - English of one review
router.post(
  "/:id/questions/:questionId/feedback-translation",
  requireAuth,
  async (req: AuthRequest, res: Response, next: NextFunction) => {
    try {
      const result = await translateFeedback(
        req.params.id as string,
        req.params.questionId as string,
        req.user!.id,
      )
      res.json(result)
    } catch (error) {
      next(error)
    }
  },
)

export default router
