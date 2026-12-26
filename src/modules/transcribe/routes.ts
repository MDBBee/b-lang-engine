import express, { Router } from "express"
import type { Response } from "express"
import { requireAuth, type AuthRequest } from "../../core/auth/middleware.js"
import { rateLimitModelCalls } from "../../core/http/rate-limit.js"
import { sttGateState } from "../../core/stt/gate.js"
import { audioFormat, TranscribeError, transcribeAudio } from "./service.js"
import { transcribeQuerySchema } from "./validation.js"

const router = Router()

const audioBody = express.raw({ type: "audio/*", limit: "8mb" })

router.post(
  "/",
  requireAuth,
  rateLimitModelCalls(),
  audioBody,
  async (req: AuthRequest, res: Response) => {
    const { lang } = transcribeQuerySchema.parse(req.query)
    const format = audioFormat(req.headers["content-type"] ?? "")
    if (!format) {
      throw new TranscribeError(
        `This browser recorded a format the transcriber does not take (${req.headers["content-type"] ?? "none"}).`,
        "TRANSCRIBE_FORMAT_UNSUPPORTED",
        415,
      )
    }
    if (!Buffer.isBuffer(req.body) || req.body.length === 0) {
      throw new TranscribeError("The recording was empty.", "TRANSCRIBE_NO_AUDIO", 400)
    }

    res.json(await transcribeAudio(req.body, format, lang, req.user!.id))
  },
)

router.get("/queue", requireAuth, (_req: AuthRequest, res: Response) => {
  const { limit, active, waiting } = sttGateState()
  res.json({ limit, active, waiting, busy: active >= limit })
})

export default router
