import { and, desc, eq, or } from "drizzle-orm"
import { db } from "../../core/database/index.js"
import { lectures, lectureFiles, lectureImages } from "../../core/database/schema.js"
import { buildKey, deleteFile as s3Delete, downloadBuffer, uploadBuffer, getFileUrl } from "../../core/storage/s3.js"
import { parsePdf } from "../../core/pdf/parser.js"
import { recognizeText } from "../../core/ocr/tesseract.js"
import { describeImage } from "../../core/vision/llm.js"
import type { CreateLectureInput } from "./validation.js"

async function describeImageSafe(buffer: Buffer): Promise<string> {
  try {
    return await describeImage(buffer)
  } catch (error) {
    console.warn("describeImage failed; using empty caption:", error)
    return ""
  }
}
import crypto from "node:crypto"
import sharp from "sharp"

function safeFilename(name: string): string {
  const base = name.replace(/[^a-zA-Z0-9._-]/g, "_")
  return `${crypto.randomUUID().slice(0, 8)}-${base}`
}

/**
 * A refusal the error handler in app.ts turns into `{ error, code }` with this status.
 * The lectures module had no error class of its own because nothing here needed to
 * refuse a request before now.
 */
export class LectureError extends Error {
  constructor(message: string, readonly code: string, readonly status = 400) {
    super(message)
    this.name = "LectureError"
  }
}

export async function createLecture(userId: string, input: CreateLectureInput) {
  // Checked here as well as by the unique index, so the student gets a sentence they can
  // act on rather than a constraint violation.
  const [clash] = await db
    .select({ id: lectures.id })
    .from(lectures)
    .where(and(eq(lectures.userId, userId), eq(lectures.name, input.name)))
    .limit(1)
  if (clash) {
    throw new LectureError(
      `You already have a lecture called "${input.name}". Choose another name.`,
      "LECTURE_NAME_TAKEN",
      409,
    )
  }

  // The scenario columns stay null for an upload, so a lecture never claims a situation
  // it was not created from.
  const [lecture] = await db
    .insert(lectures)
    .values({
      userId,
      name: input.name,
      source: input.source,
      difficulty: input.difficulty,
      isDefault: input.isDefault,
      ...(input.source === "scenario"
        ? {
            scenario: input.scenario,
            scenarioDescription: input.scenarioDescription ?? null,
            scenarioPages: input.pages,
          }
        : {}),
    })
    .returning()
  return lecture
}

export async function getUserLectures(userId: string) {
  return db
    .select()
    .from(lectures)
    .where(or(eq(lectures.userId, userId), eq(lectures.isDefault, true)))
    .orderBy(desc(lectures.createdAt))
}

export async function getLectureWithFiles(userId: string, lectureId: string) {
  const [lecture] = await db
    .select()
    .from(lectures)
    .where(eq(lectures.id, lectureId))
    .limit(1)

  if (!lecture || (lecture.userId !== userId && !lecture.isDefault)) return null

  const files = await db
    .select()
    .from(lectureFiles)
    .where(eq(lectureFiles.lectureId, lectureId))

  const filesWithImages = await Promise.all(
    files.map(async (file) => {
      const images = await db
        .select()
        .from(lectureImages)
        .where(eq(lectureImages.lectureFileId, file.id))

      const imagesWithUrls = await Promise.all(
        images.map(async (img) => ({
          ...img,
          imageUrl: await getFileUrl(img.imageUrl),
        }))
      )

      // Signed fresh on every read, exactly as the extracted images above are. A URL
      // cannot be stored: it expires, which is why the `fileUrls` column is no use for
      // opening a file. Null while the upload is unfinished — there is no object yet.
      const viewUrl = file.status === "completed" ? await getFileUrl(file.storageKey) : null

      return { ...file, viewUrl, images: imagesWithUrls }
    })
  )

  return { ...lecture, files: filesWithImages }
}

export async function verifyLectureOwnership(userId: string, lectureId: string) {
  const [lecture] = await db
    .select()
    .from(lectures)
    .where(eq(lectures.id, lectureId))
    .limit(1)

  return lecture?.userId === userId
}

export async function verifyLectureAccess(userId: string, lectureId: string) {
  const [lecture] = await db
    .select()
    .from(lectures)
    .where(eq(lectures.id, lectureId))
    .limit(1)

  return lecture?.userId === userId || lecture?.isDefault === true
}

export async function createFileRecord(
  lectureId: string,
  title: string,
  storageKey: string,
  pageCount: number
) {
  const [file] = await db
    .insert(lectureFiles)
    .values({
      lectureId,
      title,
      storageKey,
      status: "uploading",
      fileUrls: [],
      pageCount,
    })
    .returning()
  return file
}

export async function getFileRecord(lectureId: string, fileId: string) {
  const [file] = await db
    .select()
    .from(lectureFiles)
    .where(eq(lectureFiles.id, fileId))
    .limit(1)

  if (!file || file.lectureId !== lectureId) return null
  return file
}

export async function completeFileRecord(fileId: string, fileUrl: string) {
  const [file] = await db
    .update(lectureFiles)
    .set({ status: "completed", fileUrls: [fileUrl] })
    .where(eq(lectureFiles.id, fileId))
    .returning()
  return file
}

/**
 * Admin only: show this lecture to every user, or stop showing it.
 *
 * Un-sharing leaves tests people generated from it alone — those are their own records.
 */
export async function setLectureShared(lectureId: string, isDefault: boolean) {
  const [updated] = await db
    .update(lectures)
    .set({ isDefault })
    .where(eq(lectures.id, lectureId))
    .returning()
  return updated ?? null
}

export async function deleteLecture(userId: string, lectureId: string) {
  const [lecture] = await db
    .select()
    .from(lectures)
    .where(eq(lectures.id, lectureId))
    .limit(1)

  if (!lecture || lecture.userId !== userId) return false
  // Shared content is locked while it is shared: un-share it first. Cheaper than a
  // separate lock column, which every delete path would have to remember to check.
  if (lecture.isDefault) return "shared" as const

  await purgeLecture(lectureId)
  return true
}

/**
 * Drop a lecture and the S3 objects behind it, with no ownership check.
 *
 * Callers do their own authorisation first. Tests generated from it survive, because
 * test_sessions.lectureId is set-null rather than cascading.
 */
export async function purgeLecture(lectureId: string) {
  const files = await db
    .select()
    .from(lectureFiles)
    .where(eq(lectureFiles.lectureId, lectureId))

  for (const file of files) {
    await s3Delete(file.storageKey).catch(() => {})

    const images = await db
      .select()
      .from(lectureImages)
      .where(eq(lectureImages.lectureFileId, file.id))

    for (const img of images) {
      await s3Delete(img.imageUrl).catch(() => {})
    }
  }

  await db.delete(lectures).where(eq(lectures.id, lectureId))
}

export async function deleteFile(
  userId: string,
  lectureId: string,
  fileId: string
) {
  const file = await getFileRecord(lectureId, fileId)
  if (!file) return false

  const owned = await verifyLectureOwnership(userId, lectureId)
  if (!owned) return false

  const images = await db
    .select()
    .from(lectureImages)
    .where(eq(lectureImages.lectureFileId, fileId))

  await s3Delete(file.storageKey).catch(() => {})
  for (const img of images) {
    await s3Delete(img.imageUrl).catch(() => {})
  }
  await db.delete(lectureFiles).where(eq(lectureFiles.id, fileId))
  return true
}

export function generateStorageKey(userId: string, lectureId: string, originalName: string) {
  return buildKey(userId, lectureId, safeFilename(originalName))
}

export async function updateExtractionStatus(fileId: string, status: "pending" | "processing" | "completed" | "failed") {
  await db
    .update(lectureFiles)
    .set({ extractionStatus: status })
    .where(eq(lectureFiles.id, fileId))
}

export async function updateExtractedText(fileId: string, extractedText: string) {
  await db
    .update(lectureFiles)
    .set({ extractedText })
    .where(eq(lectureFiles.id, fileId))
}

export async function storeImage(
  lectureFileId: string,
  imageUrl: string,
  ocrText: string,
  visionDescription: string,
  pageNumber: number
) {
  await db.insert(lectureImages).values({
    lectureFileId,
    imageUrl,
    ocrText,
    visionDescription,
    pageNumber,
  })
}

export async function extractFileContent(
  lectureId: string,
  fileId: string,
  storageKey: string,
  title: string,
): Promise<void> {
  await updateExtractionStatus(fileId, "processing")

  try {
    const buffer = await downloadBuffer(storageKey)

    if (/\.(png|jpe?g|webp)$/i.test(title)) {
      const ocrText = await recognizeText(buffer)
      const pngBuffer = await sharp(buffer).png().toBuffer()
      const visionDescription = await describeImageSafe(pngBuffer)
      const extractedText = ocrText.trim() || visionDescription.trim()

      await updateExtractedText(fileId, extractedText)
      await storeImage(fileId, storageKey, ocrText, visionDescription, 1)
      await updateExtractionStatus(fileId, "completed")
      return
    }

    // Text and Markdown need no extraction: the file is already the text. Decoded here
    // rather than handed to parsePdf below, which is what every non-image file would
    // otherwise reach.
    if (/\.(txt|md|markdown)$/i.test(title)) {
      // Editors on Windows prepend a byte-order mark, which would otherwise show up as
      // a stray character at the top of the lesson.
      const text = buffer.toString("utf8").replace(/^﻿/, "")

      await updateExtractedText(fileId, text)
      await updateExtractionStatus(fileId, "completed")
      return
    }

    const parsed = await parsePdf(buffer)

    await updateExtractedText(fileId, parsed.markdown)

    for (const image of parsed.images) {
      const imageStorageKey = `${storageKey}/images/${crypto.randomUUID().slice(0, 8)}.png`
      await uploadBuffer(imageStorageKey, image.imageData, "image/png")

      const ocrText = await recognizeText(image.imageData)
      const visionDescription = await describeImageSafe(image.imageData)

      await storeImage(fileId, imageStorageKey, ocrText, visionDescription, image.pageNumber)
    }

    await updateExtractionStatus(fileId, "completed")
  } catch (error) {
    console.error("Extraction failed:", error)
    await updateExtractionStatus(fileId, "failed")
    throw error
  }
}
