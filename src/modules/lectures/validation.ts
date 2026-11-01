import { z } from "zod"

export const ALLOWED_CONTENT_TYPES = new Set([
  "application/pdf",
  "image/png",
  "image/jpeg",
  "image/webp",
])

export const MAX_FILE_SIZE = 50 * 1024 * 1024

export const createLectureSchema = z.object({
  name: z.string().min(1).max(200),
})

export const signUploadSchema = z.object({
  originalName: z.string().min(1).max(255),
  size: z.number().int().positive().max(MAX_FILE_SIZE),
  contentType: z.string().refine((t) => ALLOWED_CONTENT_TYPES.has(t), {
    message: "Unsupported file type",
  }),
  pageCount: z.number().int().min(0),
})

export const confirmUploadSchema = z.object({
  fileId: z.string().uuid(),
})
