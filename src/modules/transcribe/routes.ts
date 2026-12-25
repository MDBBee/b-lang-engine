import express, { Router } from "express"
import type { Response } from "express"
import { requireAuth, type AuthRequest } from "../../core/auth/middleware.js"
import { rateLimitModelCalls } from "../../core/http/rate-limit.js"
import { sttGateState } from "../../core/stt/gate.js"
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

/**
 * Whether the bundled transcriber is busy, asked **before** a recording is made.
 *
 * It exists because the browser cannot transcribe a recording after the fact: the Web
 * Speech API listens to a live microphone, not to a blob. So a student who would rather
 * not wait for a full queue has to be offered their browser's own recognition *before*
 * they speak, which means the question has to be answerable without uploading anything.
 *
 * Advisory, not a reservation. A slot may free or fill between this answer and the upload,
 * and nothing is held: the gate is still what decides, and a caller that waits is never
 * refused.
 *
 * `requireAuth` and no rate limit of its own — beyond the session check it reads two
 * numbers off a queue, querying nothing and loading no model (`stt/gate.ts` imports
 * nothing but `p-queue`).
 */
router.get("/queue", requireAuth, (_req: AuthRequest, res: Response) => {
  const { limit, active, waiting } = sttGateState()
  res.json({ limit, active, waiting, busy: active >= limit })
})

export default router
