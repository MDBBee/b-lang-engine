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

/**
 * Execute a tool the user confirmed in the chat panel. `requireAuth` only: the tool's
 * own access level is enforced by the registry executor, so an admin-only tool is
 * refused here for a normal user exactly as it would be over MCP.
 */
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
