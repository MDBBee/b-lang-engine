import { Router, Request, Response, NextFunction } from "express"
import { z } from "zod"
import { requireAdmin, requireAuth, type AuthRequest } from "../../core/auth/middleware.js"
import {
  createLectureSchema,
  signUploadSchema,
  confirmUploadSchema,
} from "./validation.js"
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

const router = Router()

/**
 * The scenario catalogue, so the dialog renders the engine's list rather than keeping a
 * second copy of these values in the view. A mismatch between the two would only show
 * up as a validation error after the student had filled the form in.
 *
 * Above the ownership-checked routes but still behind requireAuth: it is app config,
 * identical for every user.
 */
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

router.post("/", requireAuth, async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const input = createLectureSchema.parse(req.body)
    if (input.isDefault && req.user!.role !== "admin") {
      res.status(403).json({ error: "Only admins can share default lectures", code: "FORBIDDEN" })
      return
    }
    const lecture = await service.createLecture(req.user!.id, input)
    res.status(201).json(lecture)
  } catch (err) {
    next(err)
  }
})

router.get("/", requireAuth, async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const lectures = await service.getUserLectures(req.user!.id)
    res.json(lectures)
  } catch (err) {
    next(err)
  }
})

router.get("/:id", requireAuth, async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const lecture = await service.getLectureWithFiles(req.user!.id, req.params.id as string)
    if (!lecture) {
      res.status(404).json({ error: "Lecture not found", code: "LECTURE_NOT_FOUND" })
      return
    }
    res.json(lecture)
  } catch (err) {
    next(err)
  }
})

// PATCH /api/lectures/:id/shared - admin only: show this lecture to every user, or stop
const sharedSchema = z.object({ isDefault: z.boolean() })

router.patch("/:id/shared", requireAuth, requireAdmin, async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const { isDefault } = sharedSchema.parse(req.body)
    const updated = await service.setLectureShared(req.params.id as string, isDefault)
    if (!updated) {
      res.status(404).json({ error: "Lecture not found", code: "LECTURE_NOT_FOUND" })
      return
    }
    res.json({ lecture: updated })
  } catch (err) {
    next(err)
  }
})

router.delete("/:id", requireAuth, async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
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
  } catch (err) {
    next(err)
  }
})

router.post("/:id/files/sign", requireAuth, async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const lectureId = req.params.id as string
    const owned = await service.verifyLectureOwnership(req.user!.id, lectureId)
    if (!owned) {
      res.status(404).json({ error: "Lecture not found", code: "LECTURE_NOT_FOUND" })
      return
    }

    const input = signUploadSchema.parse(req.body)
    const storageKey = service.generateStorageKey(req.user!.id, lectureId, input.originalName)
    const fileRecord = await service.createFileRecord(lectureId, input.originalName, storageKey, input.pageCount)

    // The declared size is signed into the URL, so S3 refuses a body of any other
    // length. Validating it against MAX_FILE_SIZE and then not binding it left the
    // bucket open to an upload of any size for the life of the URL.
    const uploadUrl = await getUploadUrl(storageKey, input.contentType, input.size, 600)

    res.json({
      uploadUrl,
      fileId: fileRecord.id,
      storageKey,
    })
  } catch (err) {
    if (err instanceof z.ZodError) {
      res.status(400).json({ error: err.issues[0].message, code: "INVALID_INPUT" })
      return
    }
    next(err)
  }
})

router.post("/:id/files/confirm", requireAuth, async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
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

    // Queued rather than fired and forgotten. This used to be a `setImmediate` whose only
    // failure handling was a `console.error`, so a file that failed to extract left no
    // row, nothing in the tray and nothing in the history — the upload simply looked done.
    // The `ocr` lane also bounds this: extracting a picture-per-page PDF is the heaviest
    // work in the app, and several uploads at once used to run unbounded.
    await enqueueJob(
      {
        userId: req.user!.id,
        type: "lecture-extract",
        label: `Reading: ${fileRecord.title}`,
        total: 0,
      },
      async ({ signal }) =>
        service.extractFileContent(
          lectureId,
          fileId,
          fileRecord.storageKey,
          fileRecord.title,
          signal,
        ),
    )

    res.json(completedFile)
  } catch (err) {
    if (err instanceof z.ZodError) {
      res.status(400).json({ error: err.issues[0].message, code: "INVALID_INPUT" })
      return
    }
    next(err)
  }
})

router.delete("/:id/files/:fileId", requireAuth, async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const deleted = await service.deleteFile(req.user!.id, req.params.id as string, req.params.fileId as string)
    if (!deleted) {
      res.status(404).json({ error: "File not found", code: "FILE_NOT_FOUND" })
      return
    }
    res.status(204).send()
  } catch (err) {
    next(err)
  }
})

export default router
