/**
 * Private shares and the notifications they produce.
 *
 * Every route is `requireAuth` and nothing more: sharing your own content is an ordinary
 * user's action, not an admin one, and each service call is scoped to the caller — the
 * sharer for an offer, the recipient for an answer. There is no admin view of other
 * people's shares, because a private share is private.
 */
import { Router, type NextFunction, type Response } from "express"
import { z } from "zod"
import { requireAuth, type AuthRequest } from "../../core/auth/middleware.js"
import * as service from "./service.js"
import { createShareSchema, respondSchema, seenSchema } from "./validation.js"

const router = Router()
router.use(requireAuth)

const idSchema = z.string().uuid()

/** The notification list: offers waiting on me, and answers to what I sent. */
router.get("/", async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    res.json(await service.listNotifications(req.user!.id))
  } catch (err) {
    respond(err, res, next)
  }
})

/** Just the counts, cheap enough for a surface that only shows a number. */
router.get("/unread", async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    res.json({ unread: await service.countUnread(req.user!.id) })
  } catch (err) {
    respond(err, res, next)
  }
})

router.post("/", async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const input = createShareSchema.parse(req.body)
    res.status(201).json({ share: await service.shareContent(req.user!.id, input) })
  } catch (err) {
    respond(err, res, next)
  }
})

router.post("/:id/respond", async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const { accept } = respondSchema.parse(req.body)
    const result = await service.respondToShare(req.user!.id, idSchema.parse(req.params.id), accept)
    res.json(result)
  } catch (err) {
    respond(err, res, next)
  }
})

/** Reading the panel is what clears the sharer's side; nothing is deleted by it. */
router.post("/seen", async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const { ids } = seenSchema.parse(req.body ?? {})
    await service.markAnswersSeen(req.user!.id, ids)
    res.status(204).end()
  } catch (err) {
    respond(err, res, next)
  }
})

/**
 * What this user may share, for the picker. Their own content only, by definition.
 */
router.get("/shareable", async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    res.json(await service.listShareable(req.user!.id))
  } catch (err) {
    respond(err, res, next)
  }
})

/**
 * Every private share, for the Shared content panel.
 *
 * Open to every signed-in user and scoped to them; an admin sees all of them. The answer
 * carries the scope it used, so the client never infers its own role.
 */
router.get("/private", async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    res.json(await service.listPrivateShares(req.user!.id, req.user!.role === "admin"))
  } catch (err) {
    respond(err, res, next)
  }
})

/**
 * Take a share back: withdraw an offer, or revoke access the recipient already has.
 *
 * Owner-scoped to the sharer, and a miss answers 404 rather than 403 — an admin may read
 * every share but revoking is the sharer's own action.
 */
router.delete("/:id", async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const outcome = await service.revokeShare(req.user!.id, idSchema.parse(req.params.id))
    if (!outcome) {
      res.status(404).json({ error: "Not found.", code: "NOT_FOUND" })
      return
    }
    res.json({ outcome })
  } catch (err) {
    respond(err, res, next)
  }
})

function respond(err: unknown, res: Response, next: NextFunction) {
  if (err instanceof z.ZodError) {
    res.status(400).json({ error: err.issues[0].message, code: "VALIDATION_ERROR" })
    return
  }
  if (err instanceof service.ShareError) {
    res.status(err.status).json({ error: err.message, code: err.code })
    return
  }
  next(err)
}

export default router
