import express, { Router } from "express"
import type { Response } from "express"
import { requireAuth, type AuthRequest } from "../../core/auth/middleware.js"
import { isProOrAdmin } from "../../core/auth/roles.js"
import { rateLimitModelCalls } from "../../core/http/rate-limit.js"
import { AUTO_LANGUAGE } from "../../core/stt/whisper.js"
import { audioFormat, TranscribeError, transcribeAudio } from "./service.js"
import { transcribeQuerySchema } from "./validation.js"

const router = Router()

/**
 * How long a recording may be, as bytes.
 *
 * The browser caps the recording by time, so this is the backstop rather than the limit a
 * speaker meets. It is a route-level parser because the app-wide `express.json` 2mb limit
 * governs JSON alone, and audio arrives as raw bytes — base64 in a JSON body would cost a
 * third more for nothing.
 */
const audioBody = express.raw({ type: "audio/*", limit: "8mb" })

// POST /api/transcribe - text for one recording, for browsers that cannot recognise
// speech themselves. The body is the audio; its content type says which format.
router.post(
  "/",
  requireAuth,
  rateLimitModelCalls(),
  audioBody,
  async (req: AuthRequest, res: Response) => {
    const { lang } = transcribeQuerySchema.parse(req.query)
    // Detection is the one dictation choice a role gates. Refused here rather than in the
    // service, because the service is given a user id and this is a question about the
    // caller — and a refusal must cost no model time.
    if (lang === AUTO_LANGUAGE && !isProOrAdmin(req.user!.role)) {
      throw new TranscribeError(
        "Detecting the language automatically is a Pro feature. Choose FI or EN.",
        "TRANSCRIBE_AUTO_FORBIDDEN",
        403,
      )
    }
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

export default router
