import { Router, Request, Response, NextFunction } from "express"
import { z } from "zod"
import { requireAuth, type AuthRequest } from "../../core/auth/middleware.js"
import { updateTutorialSchema } from "./validation.js"
import * as service from "./service.js"

const router = Router({ mergeParams: true })

router.get("/", requireAuth, async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const lectureId = req.params.id as string
    const tutorial = await service.getTutorial(lectureId, req.user!.id)

    if (!tutorial) {
      res.status(204).send()
      return
    }

    res.json({ tutorial })
  } catch (err) {
    next(err)
  }
})

router.post("/", requireAuth, async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const lectureId = req.params.id as string

    await service.generateTutorialWithFallback(lectureId, req.user!.id, res)
  } catch (err) {
    if (!res.headersSent) {
      next(err)
    }
  }
})

router.put("/", requireAuth, async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const lectureId = req.params.id as string
    const { content } = updateTutorialSchema.parse(req.body)
    const tutorial = await service.updateTutorialContent(lectureId, req.user!.id, content)
    res.json({ tutorial })
  } catch (err) {
    if (err instanceof z.ZodError) {
      res.status(400).json({ error: err.issues[0].message, code: "INVALID_INPUT" })
      return
    }
    next(err)
  }
})

export default router
