import { Router, Response } from "express"
import { requireAuth, type AuthRequest } from "../../core/auth/middleware.js"
import { rateLimitModelCalls } from "../../core/http/rate-limit.js"
import { executeToolSchema, sendMessageSchema } from "./validation.js"
import * as service from "./service.js"

const router = Router()

router.post(
  "/prepare-local",
  requireAuth,
  rateLimitModelCalls(),
  async (req: AuthRequest, res: Response) => {
    const input = sendMessageSchema.parse(req.body)
    const prepared = await service.prepareLocalChat(req.user!.id, input)
    res.json(prepared)
  },
)

router.post(
  "/message",
  requireAuth,
  rateLimitModelCalls(),
  async (req: AuthRequest, res: Response) => {
    const input = sendMessageSchema.parse(req.body)
    await service.streamChatMessage(
      {
        id: req.user!.id,
        role: req.user!.role ?? "",
        cookie: req.headers.cookie ?? "",
      },
      input,
      res,
    )
  },
)

router.post(
  "/tools/execute",
  requireAuth,
  rateLimitModelCalls(),
  async (req: AuthRequest, res: Response) => {
    const input = executeToolSchema.parse(req.body)
    const result = await service.runConfirmedTool(
      {
        id: req.user!.id,
        role: req.user!.role ?? "",
        cookie: req.headers.cookie ?? "",
      },
      input,
    )
    res.json({ ok: true, result: result ?? null })
  },
)

export default router
