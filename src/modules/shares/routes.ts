import { Router, type Response } from "express"
import { z } from "zod"
import { requireAuth, type AuthRequest } from "../../core/auth/middleware.js"
import * as service from "./service.js"
import { createShareSchema, respondSchema, seenSchema } from "./validation.js"

const router = Router()
router.use(requireAuth)

const idSchema = z.uuid()

router.get("/", async (req: AuthRequest, res: Response) => {
  res.json(await service.listNotifications(req.user!.id))
})

router.get("/unread", async (req: AuthRequest, res: Response) => {
  res.json({ unread: await service.countUnread(req.user!.id) })
})

router.post("/", async (req: AuthRequest, res: Response) => {
  const input = createShareSchema.parse(req.body)
  res.status(201).json({ share: await service.shareContent(req.user!.id, input) })
})

router.post("/:id/respond", async (req: AuthRequest, res: Response) => {
  const { accept } = respondSchema.parse(req.body)
  const result = await service.respondToShare(req.user!.id, idSchema.parse(req.params.id), accept)
  res.json(result)
})

router.post("/seen", async (req: AuthRequest, res: Response) => {
  const { ids } = seenSchema.parse(req.body ?? {})
  await service.markAnswersSeen(req.user!.id, ids)
  res.status(204).end()
})

router.get("/shareable", async (req: AuthRequest, res: Response) => {
  res.json(await service.listShareable(req.user!.id))
})

router.get("/private", async (req: AuthRequest, res: Response) => {
  res.json(await service.listPrivateShares(req.user!.id, req.user!.role === "admin"))
})

router.delete("/:id", async (req: AuthRequest, res: Response) => {
  const outcome = await service.revokeShare(req.user!.id, idSchema.parse(req.params.id))
  if (!outcome) {
    res.status(404).json({ error: "Not found.", code: "NOT_FOUND" })
    return
  }
  res.json({ outcome })
})

export default router
