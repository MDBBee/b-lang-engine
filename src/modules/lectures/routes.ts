import { Router, Response } from "express"
import { z } from "zod"
import { requireAdmin, requireAuth, type AuthRequest } from "../../core/auth/middleware.js"
import {
  MAX_FILES_PER_LECTURE,
  createLectureSchema,
  signUploadSchema,
  confirmUploadSchema,
} from "./validation.js"
import * as extraction from "./extraction.service.js"
import * as service from "./service.js"
import { getUploadUrl, objectExists, getFileUrl } from "../../core/storage/s3.js"
import { enqueueJob } from "../../core/jobs/queue.js"
import {
  CUSTOM_SCENARIO,
  DEFAULT_DIFFICULTY,
  LECTURE_DIFFICULTIES,
  LECTURE_SCENARIOS,
  MAX_SCENARIO_PAGES,
  MIN_SCENARIO_PAGES,
} from "./scenarios.js"
import { assertUploadWithinCap, spendAllowance } from "../limits/service.js"
import { rateLimitModelCalls } from "../../core/http/rate-limit.js"
import { speakSchema } from "../tts/validation.js"

const router = Router()

router.get("/scenarios", requireAuth, (_req: AuthRequest, res: Response) => {
  res.json({
    scenarios: [
      { value: CUSTOM_SCENARIO, label: "Custom: describe the scenario" },
      ...Object.entries(LECTURE_SCENARIOS).map(([value, preset]) => ({
        value,
        label: preset.label,
      })),
    ],
    minPages: MIN_SCENARIO_PAGES,
    maxPages: MAX_SCENARIO_PAGES,
    difficulties: Object.entries(LECTURE_DIFFICULTIES).map(([value, level]) => ({
      value,
      label: level.label,
      hint: level.hint,
    })),
    defaultDifficulty: DEFAULT_DIFFICULTY,
  })
})

router.post("/", requireAuth, async (req: AuthRequest, res: Response) => {
  const input = createLectureSchema.parse(req.body)
  if (input.isDefault && req.user!.role !== "admin") {
    res.status(403).json({ error: "Only admins can share default lectures", code: "FORBIDDEN" })
    return
  }
  const lecture = await service.createLecture(req.user!.id, input)
  res.status(201).json(lecture)
})

router.get("/", requireAuth, async (req: AuthRequest, res: Response) => {
  const lectures = await service.getUserLectures(req.user!.id)
  res.json(lectures)
})

router.get("/:id", requireAuth, async (req: AuthRequest, res: Response) => {
  const lecture = await service.getLectureWithFiles(req.user!.id, req.params.id as string)
  if (!lecture) {
    res.status(404).json({ error: "Lecture not found", code: "LECTURE_NOT_FOUND" })
    return
  }
  res.json(lecture)
})

const sharedSchema = z.object({ isDefault: z.boolean() })

router.patch("/:id/shared", requireAuth, requireAdmin, async (req: AuthRequest, res: Response) => {
  const { isDefault } = sharedSchema.parse(req.body)
  const updated = await service.setLectureShared(req.params.id as string, isDefault)
  if (!updated) {
    res.status(404).json({ error: "Lecture not found", code: "LECTURE_NOT_FOUND" })
    return
  }
  res.json({ lecture: updated })
})

router.delete("/:id", requireAuth, async (req: AuthRequest, res: Response) => {
  const deleted = await service.deleteLecture(req.user!.id, req.params.id as string)
  if (deleted === "shared") {
    res.status(409).json({
      error: "This lecture is shared with every user. Stop sharing it before deleting.",
      code: "LECTURE_SHARED",
    })
    return
  }
  if (!deleted) {
    res.status(404).json({ error: "Lecture not found", code: "LECTURE_NOT_FOUND" })
    return
  }
  res.status(204).send()
})

router.post(
  "/:id/files/sign",
  requireAuth,
  rateLimitModelCalls(),
  async (req: AuthRequest, res: Response) => {
    const lectureId = req.params.id as string
    const owned = await service.verifyLectureOwnership(req.user!.id, lectureId)
    if (!owned) {
      res.status(404).json({ error: "Lecture not found", code: "LECTURE_NOT_FOUND" })
      return
    }

    const input = signUploadSchema.parse(req.body)

    await assertUploadWithinCap(req.user!.id, input.size)

    if (
      req.user!.role !== "admin" &&
      (await service.countLectureFiles(lectureId)) >= MAX_FILES_PER_LECTURE
    ) {
      res.status(409).json({
        error: `A lecture can hold up to ${MAX_FILES_PER_LECTURE} files.`,
        code: "TOO_MANY_FILES",
      })
      return
    }

    await spendAllowance(req.user!.id, "upload")

    const storageKey = service.generateStorageKey(req.user!.id, lectureId, input.originalName)
    const fileRecord = await service.createFileRecord(
      lectureId,
      input.originalName,
      storageKey,
      input.pageCount,
    )

    const uploadUrl = await getUploadUrl(storageKey, input.contentType, input.size, 600)

    res.json({
      uploadUrl,
      fileId: fileRecord.id,
      storageKey,
    })
  },
)

router.post("/:id/files/confirm", requireAuth, async (req: AuthRequest, res: Response) => {
  const lectureId = req.params.id as string
  const owned = await service.verifyLectureOwnership(req.user!.id, lectureId)
  if (!owned) {
    res.status(404).json({ error: "Lecture not found", code: "LECTURE_NOT_FOUND" })
    return
  }

  const { fileId } = confirmUploadSchema.parse(req.body)
  const fileRecord = await service.getFileRecord(lectureId, fileId)

  if (!fileRecord) {
    res.status(404).json({ error: "File not found", code: "FILE_NOT_FOUND" })
    return
  }

  const exists = await objectExists(fileRecord.storageKey)
  if (!exists.exists) {
    res.status(400).json({ error: "Upload not completed", code: "UPLOAD_NOT_COMPLETED" })
    return
  }

  const fileUrl = await getFileUrl(fileRecord.storageKey, 3600 * 24 * 7)
  const completedFile = await service.completeFileRecord(fileId, fileUrl)

  if (!completedFile) {
    res.json(fileRecord)
    return
  }

  const queued = await enqueueJob(
    {
      userId: req.user!.id,
      type: "lecture-extract",
      label: `Reading: ${fileRecord.title}`,
      total: 0,
    },
    async ({ signal }) =>
      extraction.extractFileContent(
        lectureId,
        fileId,
        fileRecord.storageKey,
        fileRecord.title,
        signal,
      ),
  )

  queued.signal.addEventListener("abort", () => {
    void extraction.failQueuedExtraction(fileId)
  })

  res.json(completedFile)
})

router.post(
  "/:id/tts",
  requireAuth,
  rateLimitModelCalls(),
  async (req: AuthRequest, res: Response) => {
    const { text } = speakSchema.parse(req.body)
    res.json(await service.speakLectureVocabulary(req.user!.id, req.params.id as string, text))
  },
)

router.delete("/:id/files/:fileId", requireAuth, async (req: AuthRequest, res: Response) => {
  const deleted = await service.deleteFile(
    req.user!.id,
    req.params.id as string,
    req.params.fileId as string,
  )
  if (!deleted) {
    res.status(404).json({ error: "File not found", code: "FILE_NOT_FOUND" })
    return
  }
  res.status(204).send()
})

export default router
