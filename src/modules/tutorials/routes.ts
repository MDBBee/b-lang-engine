import { Router, Response, NextFunction } from "express"
import { requireAuth, type AuthRequest } from "../../core/auth/middleware.js"
import { rateLimitModelCalls } from "../../core/http/rate-limit.js"
import { regenerateTutorialSchema, updateTutorialSchema } from "./validation.js"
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

/**
 * Attaches to a generation already in flight, so a student who left the workspace and
 * came back resumes the same run from its checkpoint instead of starting a second one.
 * 204 when nothing is running — the caller then decides whether to start one.
 */
router.get("/stream", requireAuth, (req: AuthRequest, res: Response) => {
  const lectureId = req.params.id as string
  const run = service.liveRun(lectureId, req.user!.id)

  if (!run) {
    res.status(204).send()
    return
  }

  service.attachToRun(run, res)
})

router.post(
  "/",
  requireAuth,
  rateLimitModelCalls(),
  async (req: AuthRequest, res: Response, next: NextFunction) => {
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
  },
)

/**
 * Stops the generation running for this lecture. The model stream is aborted so a
 * student who changed their mind stops paying for it, and the lesson already saved — if
 * any — is left exactly as it was. 404 when there is nothing running.
 */
router.delete("/stream", requireAuth, (req: AuthRequest, res: Response) => {
  const lectureId = req.params.id as string

  if (!service.cancelRun(lectureId, req.user!.id)) {
    res.status(404).json({ error: "No generation is running", code: "TUTORIAL_RUN_NOT_FOUND" })
    return
  }

  res.status(204).send()
})

/**
 * The lesson's English translations, streamed as each batch is translated and stored once
 * the last one lands.
 *
 * POST rather than GET because a miss spends credits. Errors raised before the stream
 * opens go to `next(err)` as ordinary JSON; anything after arrives as an SSE `error`
 * event, which is why the service draws that line itself.
 *
 * `?refresh=1` discards the stored translation and asks the model again, which is how a
 * change to the prompt below reaches a lesson that already has English. A query flag
 * rather than a body field because the ordinary Translate call sends no body at all, and
 * Express 5 leaves `req.body` undefined rather than `{}` — a schema parse would 400 the
 * common path to serve the rare one.
 */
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
