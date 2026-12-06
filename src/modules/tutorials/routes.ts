import { Router, Request, Response, NextFunction } from "express"
import { z } from "zod"
import { requireAuth, type AuthRequest } from "../../core/auth/middleware.js"
import { rateLimitModelCalls } from "../../core/http/rate-limit.js"
import { regenerateTutorialSchema, updateTutorialSchema } from "./validation.js"
import * as service from "./service.js"
import { streamTutorialTranslation } from "./translation.service.js"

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

/**
 * Attaches to a generation already in flight, so a student who left the workspace and
 * came back resumes the same run from its checkpoint instead of starting a second one.
 * 204 when nothing is running — the caller then decides whether to start one.
 */
router.get("/stream", requireAuth, (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const lectureId = req.params.id as string
    const run = service.liveRun(lectureId, req.user!.id)

    if (!run) {
      res.status(204).send()
      return
    }

    service.attachToRun(run, res)
  } catch (err) {
    next(err)
  }
})

router.post("/", requireAuth, rateLimitModelCalls(), async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const lectureId = req.params.id as string
    // An empty body is the plain "generate this lecture" call; a regenerate sends the
    // options the student changed in the dialog.
    const options = regenerateTutorialSchema.parse(req.body ?? {})

    await service.generateTutorialWithFallback(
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
})

/**
 * Stops the generation running for this lecture. The model stream is aborted so a
 * student who changed their mind stops paying for it, and the lesson already saved — if
 * any — is left exactly as it was. 404 when there is nothing running.
 */
router.delete("/stream", requireAuth, (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const lectureId = req.params.id as string

    if (!service.cancelRun(lectureId, req.user!.id)) {
      res.status(404).json({ error: "No generation is running", code: "TUTORIAL_RUN_NOT_FOUND" })
      return
    }

    res.status(204).send()
  } catch (err) {
    next(err)
  }
})

/**
 * The lesson's English translations, streamed as each batch is translated and stored once
 * the last one lands.
 *
 * POST rather than GET because a miss spends credits. Errors raised before the stream
 * opens go to `next(err)` as ordinary JSON; anything after arrives as an SSE `error`
 * event, which is why the service draws that line itself.
 */
router.post("/translation", requireAuth, rateLimitModelCalls(), async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const lectureId = req.params.id as string
    await streamTutorialTranslation(lectureId, req.user!.id, res)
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
    const tutorial = await service.updateTutorialContent(
      lectureId,
      req.user!.id,
      content,
      req.user!.role === "admin",
    )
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
