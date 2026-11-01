import { Router, Response, NextFunction } from "express"
import { z } from "zod"
import { requireAuth, type AuthRequest } from "../../core/auth/middleware.js"
import { sendMessageSchema } from "./validation.js"
import * as service from "./service.js"

const router = Router()

router.post(
  "/prepare-local",
  requireAuth,
  async (req: AuthRequest, res: Response, next: NextFunction) => {
    try {
      const input = sendMessageSchema.parse(req.body)
      const prepared = await service.prepareLocalChat(req.user!.id, input)
      res.json(prepared)
    } catch (err) {
      if (err instanceof z.ZodError) {
        res.status(400).json({ error: err.issues[0].message, code: "INVALID_INPUT" })
        return
      }
      if (err instanceof service.ChatbotError) {
        res.status(err.code === "INVALID_CONTEXT_FILES" ? 400 : 409).json({
          error: err.message,
          code: err.code,
        })
        return
      }
      next(err)
    }
  },
)

router.post(
  "/message",
  requireAuth,
  async (req: AuthRequest, res: Response, next: NextFunction) => {
    try {
      const input = sendMessageSchema.parse(req.body)
      await service.streamChatMessage(req.user!.id, input, res)
    } catch (err) {
      if (err instanceof z.ZodError) {
        if (!res.headersSent) {
          res.status(400).json({ error: err.issues[0].message, code: "INVALID_INPUT" })
        }
        return
      }
      if (err instanceof service.ChatbotError) {
        if (!res.headersSent) {
          res.status(err.code === "INVALID_CONTEXT_FILES" ? 400 : 404).json({
            error: err.message,
            code: err.code,
          })
        }
        return
      }
      if (!res.headersSent) {
        next(err)
      }
    }
  }
)

export default router
