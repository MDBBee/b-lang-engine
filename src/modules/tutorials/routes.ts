import { Router, Response, NextFunction } from "express"
import { requireAuth, type AuthRequest } from "../../core/auth/middleware.js"
import { rateLimitModelCalls } from "../../core/http/rate-limit.js"
import { regenerateTutorialSchema, updateTutorialSchema } from "./validation.js"
import * as generation from "./generation.service.js"
import * as service from "./service.js"
import { streamTutorialTranslation } from "./translation.service.js"

const router = Router({ mergeParams: true })

router.get("/", requireAuth, async (req: AuthRequest, res: Response) => {
  const lectureId = req.params.id as string
  const tutorial = await service.getTutorial(lectureId, req.user!.id)

  if (!tutorial) {
    res.status(204).send()
    return
  }

  res.json({ tutorial })
})

router.get("/stream", requireAuth, (req: AuthRequest, res: Response) => {
  const lectureId = req.params.id as string
  const run = generation.liveRun(lectureId, req.user!.id)

  if (!run) {
    res.status(204).send()
    return
  }

  generation.attachToRun(run, res)
})

router.post(
  "/",
  requireAuth,
  rateLimitModelCalls(),
  async (req: AuthRequest, res: Response, next: NextFunction) => {
    try {
      const lectureId = req.params.id as string
      const options = regenerateTutorialSchema.parse(req.body ?? {})

      await generation.generateTutorialWithFallback(
        lectureId,
        req.user!.id,
        res,
        options,
        req.user!.role === "admin",
      )
    } catch (err) {
      if (!res.headersSent) {
        next(err)
      }
    }
  },
)

router.delete("/stream", requireAuth, (req: AuthRequest, res: Response) => {
  const lectureId = req.params.id as string

  if (!generation.cancelRun(lectureId, req.user!.id)) {
    res.status(404).json({ error: "No generation is running", code: "TUTORIAL_RUN_NOT_FOUND" })
    return
  }

  res.status(204).send()
})

router.post(
  "/translation",
  requireAuth,
  rateLimitModelCalls(),
  async (req: AuthRequest, res: Response, next: NextFunction) => {
    try {
      const lectureId = req.params.id as string
      await streamTutorialTranslation(lectureId, req.user!.id, res, {
        refresh: req.query.refresh === "1",
        isAdmin: req.user!.role === "admin",
      })
    } catch (err) {
      if (!res.headersSent) {
        next(err)
      }
    }
  },
)

router.put("/", requireAuth, async (req: AuthRequest, res: Response) => {
  const lectureId = req.params.id as string
  const { content } = updateTutorialSchema.parse(req.body)
  const tutorial = await service.updateTutorialContent(
    lectureId,
    req.user!.id,
    content,
    req.user!.role === "admin",
  )
  res.json({ tutorial })
})

export default router
