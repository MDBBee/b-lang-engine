import { Router, Request, Response, NextFunction } from "express"
import { z } from "zod"
import { requireAuth, type AuthRequest } from "../../core/auth/middleware.js"
import {
  createLectureSchema,
  signUploadSchema,
  confirmUploadSchema,
} from "./validation.js"
import * as service from "./service.js"
import { getUploadUrl, objectExists, getFileUrl } from "../../core/storage/s3.js"

const router = Router()

router.post("/", requireAuth, async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const { name } = createLectureSchema.parse(req.body)
    const lecture = await service.createLecture(req.user!.id, name)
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

router.delete("/:id", requireAuth, async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const deleted = await service.deleteLecture(req.user!.id, req.params.id as string)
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

    const uploadUrl = await getUploadUrl(storageKey, input.contentType, 600)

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

    setImmediate(() => {
      service.extractFileContent(lectureId, fileId, fileRecord.storageKey, fileRecord.title).catch((err) => {
        console.error(`Async extraction failed for file ${fileId}:`, err)
      })
    })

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
