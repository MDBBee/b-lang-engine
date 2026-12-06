import { Router, Response, NextFunction } from "express"
import { z } from "zod"
import { requireAuth, type AuthRequest } from "../../core/auth/middleware.js"
import { rateLimitModelCalls } from "../../core/http/rate-limit.js"
import { executeToolSchema, sendMessageSchema } from "./validation.js"
import { ToolError } from "../../core/tools/runners.js"
import * as service from "./service.js"

const router = Router()

router.post(
  "/prepare-local",
  requireAuth,
  rateLimitModelCalls(),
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
  rateLimitModelCalls(),
  async (req: AuthRequest, res: Response, next: NextFunction) => {
    try {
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

/**
 * Execute a tool the user confirmed in the chat panel. `requireAuth` only: the tool's
 * own access level is enforced by the registry executor, so an admin-only tool is
 * refused here for a normal user exactly as it would be over MCP.
 */
router.post(
  "/tools/execute",
  requireAuth,
  rateLimitModelCalls(),
  async (req: AuthRequest, res: Response, next: NextFunction) => {
    try {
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
    } catch (err) {
      if (err instanceof z.ZodError) {
        res.status(400).json({ error: err.issues[0].message, code: "INVALID_INPUT" })
        return
      }
      if (err instanceof ToolError) {
        res.status(err.status).json({ error: err.message, code: err.code })
        return
      }
      next(err)
    }
  },
)

export default router
