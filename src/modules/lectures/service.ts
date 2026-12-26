import { and, desc, eq, exists, inArray, ne, or, sql } from "drizzle-orm"
import { db } from "../../core/database/index.js"
import {
  lectures,
  lectureAudio,
  lectureFiles,
  lectureImages,
  tutorials,
  contentShares,
} from "../../core/database/schema.js"
import {
  hasAcceptedLectureShare,
  lectureSharedWith,
  sharedByUser,
  sharedWithUser,
} from "../shares/access.js"
import {
  buildKey,
  forgetFile,
  downloadBuffer,
  uploadBuffer,
  getFileUrl,
} from "../../core/storage/s3.js"
import { captionableImages, extractDocument } from "../../core/extract/liteparse.js"
import { playbackUrl, storeFinnishAudio } from "../../core/tts/cache.js"
import { ttsVoiceFor } from "../settings/service.js"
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

export class LectureError extends Error {
  constructor(
    message: string,
    readonly code: string,
    readonly status = 400,
  ) {
    super(message)
    this.name = "LectureError"
  }
}

export async function createLecture(userId: string, input: CreateLectureInput) {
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
    .select({
      id: lectures.id,
      userId: lectures.userId,
      name: lectures.name,
      source: lectures.source,
      scenario: lectures.scenario,
      scenarioDescription: lectures.scenarioDescription,
      scenarioPages: lectures.scenarioPages,
      difficulty: lectures.difficulty,
      isDefault: lectures.isDefault,
      createdAt: lectures.createdAt,
      generationError: sql<
        string | null
      >`case when ${lectures.userId} = ${userId} then ${lectures.generationError} else null end`,
      hasTutorial: exists(
        db
          .select({ one: sql`1` })
          .from(tutorials)
          .where(eq(tutorials.lectureId, lectures.id)),
      ),
      sharedWithMe: sharedWithUser(userId, contentShares.lectureId, lectures.id),
      sharedByMe: sharedByUser(userId, contentShares.lectureId, lectures.id),
      hasFailedFiles: exists(
        db
          .select({ one: sql`1` })
          .from(lectureFiles)
          .where(
            and(
              eq(lectureFiles.lectureId, lectures.id),
              eq(lectureFiles.extractionStatus, "failed"),
            ),
          ),
      ),
    })
    .from(lectures)
    .where(
      and(
        ne(lectures.source, "taxi"),
        or(
          eq(lectures.userId, userId),
          eq(lectures.isDefault, true),
          lectureSharedWith(userId, lectures.id),
        ),
      ),
    )
    .orderBy(desc(lectures.createdAt))
}

export async function getLectureWithFiles(userId: string, lectureId: string) {
  const [lecture] = await db.select().from(lectures).where(eq(lectures.id, lectureId)).limit(1)

  if (!lecture) return null
  const mayRead =
    lecture.userId === userId ||
    lecture.isDefault ||
    (await hasAcceptedLectureShare(userId, lectureId))
  if (!mayRead) return null

  const files = await db.select().from(lectureFiles).where(eq(lectureFiles.lectureId, lectureId))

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
        })),
      )

      const viewUrl = file.status === "completed" ? await getFileUrl(file.storageKey) : null

      return { ...file, viewUrl, images: imagesWithUrls }
    }),
  )

  return { ...lecture, files: filesWithImages }
}

export async function verifyLectureOwnership(userId: string, lectureId: string) {
  const [lecture] = await db.select().from(lectures).where(eq(lectures.id, lectureId)).limit(1)

  return lecture?.userId === userId
}

export async function verifyLectureAccess(userId: string, lectureId: string) {
  const [lecture] = await db.select().from(lectures).where(eq(lectures.id, lectureId)).limit(1)

  if (!lecture) return false
  return (
    lecture.userId === userId ||
    lecture.isDefault === true ||
    (await hasAcceptedLectureShare(userId, lectureId))
  )
}

export async function speakLectureVocabulary(
  userId: string,
  lectureId: string,
  text: string,
): Promise<{ url: string }> {
  if (!(await verifyLectureAccess(userId, lectureId))) {
    throw new LectureError("Lecture not found", "LECTURE_NOT_FOUND", 404)
  }

  const voice = await ttsVoiceFor(userId)
  const key = await storeFinnishAudio(text, voice)

  return { url: await playbackUrl(key) }
}

export async function createFileRecord(
  lectureId: string,
  title: string,
  storageKey: string,
  pageCount: number,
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
  const [file] = await db.select().from(lectureFiles).where(eq(lectureFiles.id, fileId)).limit(1)

  if (!file || file.lectureId !== lectureId) return null
  return file
}

export async function completeFileRecord(fileId: string, fileUrl: string) {
  const [file] = await db
    .update(lectureFiles)
    .set({ status: "completed", fileUrls: [fileUrl] })
    .where(and(eq(lectureFiles.id, fileId), eq(lectureFiles.status, "uploading")))
    .returning()
  return file ?? null
}

export async function setLectureShared(lectureId: string, isDefault: boolean) {
  const [updated] = await db
    .update(lectures)
    .set({ isDefault })
    .where(eq(lectures.id, lectureId))
    .returning()
  return updated ?? null
}

export async function deleteLecture(userId: string, lectureId: string) {
  const [lecture] = await db.select().from(lectures).where(eq(lectures.id, lectureId)).limit(1)

  if (!lecture || lecture.userId !== userId) return false
  if (lecture.isDefault) return "shared" as const

  await purgeLecture(lectureId)
  return true
}

export async function userLectureObjectKeys(userId: string): Promise<string[]> {
  const owned = await db
    .select({ id: lectures.id })
    .from(lectures)
    .where(and(eq(lectures.userId, userId), eq(lectures.isDefault, false)))
  if (owned.length === 0) return []

  const lectureIds = owned.map((lecture) => lecture.id)

  const audio = await db
    .select({ storageKey: lectureAudio.storageKey })
    .from(lectureAudio)
    .where(inArray(lectureAudio.lectureId, lectureIds))
  const audioKeys = audio.map((clip) => clip.storageKey)

  const files = await db
    .select({ id: lectureFiles.id, storageKey: lectureFiles.storageKey })
    .from(lectureFiles)
    .where(inArray(lectureFiles.lectureId, lectureIds))
  if (files.length === 0) return audioKeys

  const images = await db
    .select({ imageUrl: lectureImages.imageUrl })
    .from(lectureImages)
    .where(
      inArray(
        lectureImages.lectureFileId,
        files.map((file) => file.id),
      ),
    )

  return [
    ...files.map((file) => file.storageKey),
    ...images.map((image) => image.imageUrl),
    ...audioKeys,
  ]
}

export async function purgeLecture(lectureId: string) {
  const audio = await db
    .select({ storageKey: lectureAudio.storageKey })
    .from(lectureAudio)
    .where(eq(lectureAudio.lectureId, lectureId))

  for (const clip of audio) {
    await forgetFile(clip.storageKey, "lecture audio")
  }

  const files = await db.select().from(lectureFiles).where(eq(lectureFiles.lectureId, lectureId))

  for (const file of files) {
    await forgetFile(file.storageKey, "lecture file")

    const images = await db
      .select()
      .from(lectureImages)
      .where(eq(lectureImages.lectureFileId, file.id))

    for (const img of images) {
      await forgetFile(img.imageUrl, "lecture image")
    }
  }

  await db.delete(lectures).where(eq(lectures.id, lectureId))
}

export async function deleteFile(userId: string, lectureId: string, fileId: string) {
  const file = await getFileRecord(lectureId, fileId)
  if (!file) return false

  const owned = await verifyLectureOwnership(userId, lectureId)
  if (!owned) return false

  const images = await db
    .select()
    .from(lectureImages)
    .where(eq(lectureImages.lectureFileId, fileId))

  await forgetFile(file.storageKey, "lecture file")
  for (const img of images) {
    await forgetFile(img.imageUrl, "lecture image")
  }
  await db.delete(lectureFiles).where(eq(lectureFiles.id, fileId))
  return true
}

export function generateStorageKey(userId: string, lectureId: string, originalName: string) {
  return buildKey(userId, lectureId, safeFilename(originalName))
}

export async function updateExtractionStatus(
  fileId: string,
  status: "pending" | "processing" | "completed" | "failed",
) {
  await db.update(lectureFiles).set({ extractionStatus: status }).where(eq(lectureFiles.id, fileId))
}

export async function failInterruptedExtractions(): Promise<number> {
  const stranded = await db
    .update(lectureFiles)
    .set({ extractionStatus: "failed" })
    .where(
      and(
        eq(lectureFiles.status, "completed"),
        inArray(lectureFiles.extractionStatus, ["pending", "processing"]),
      ),
    )
    .returning({ id: lectureFiles.id })
  return stranded.length
}

export async function failQueuedExtraction(fileId: string): Promise<void> {
  await db
    .update(lectureFiles)
    .set({ extractionStatus: "failed" })
    .where(and(eq(lectureFiles.id, fileId), eq(lectureFiles.extractionStatus, "pending")))
}

export async function updateExtractedText(fileId: string, extractedText: string) {
  await db.update(lectureFiles).set({ extractedText }).where(eq(lectureFiles.id, fileId))
}

export async function storeImage(
  lectureFileId: string,
  imageUrl: string,
  ocrText: string,
  visionDescription: string,
  pageNumber: number,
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
  signal?: AbortSignal,
): Promise<void> {
  await updateExtractionStatus(fileId, "processing")

  try {
    const buffer = await downloadBuffer(storageKey)

    if (/\.(png|jpe?g|webp)$/i.test(title)) {
      const document = await extractDocument(buffer)
      const ocrText = document.pages.map((page) => page.text).join("\n\n")
      const pngBuffer = await sharp(buffer).png().toBuffer()
      const visionDescription = await describeImageSafe(pngBuffer)
      const extractedText = ocrText.trim() || visionDescription.trim()

      await updateExtractedText(fileId, extractedText)
      await storeImage(fileId, storageKey, ocrText, visionDescription, 1)
      await updateExtractionStatus(fileId, "completed")
      return
    }

    if (/\.(txt|md|markdown)$/i.test(title)) {
      const text = buffer.toString("utf8").replace(/^﻿/, "")

      await updateExtractedText(fileId, text)
      await updateExtractionStatus(fileId, "completed")
      return
    }

    const document = await extractDocument(buffer)

    await updateExtractedText(fileId, document.pages.map((page) => page.markdown).join("\n\n"))

    for (const image of captionableImages(document)) {
      if (signal?.aborted) throw new Error("Extraction cancelled")

      const pngBuffer = await sharp(image.bytes).png().toBuffer()
      const imageStorageKey = `${storageKey}/images/${crypto.randomUUID().slice(0, 8)}.png`

      const imageDocument = await extractDocument(image.bytes)
      const ocrText = imageDocument.pages
        .map((page) => page.text)
        .join(" ")
        .trim()
      const visionDescription = await describeImageSafe(pngBuffer)

      await uploadBuffer(imageStorageKey, pngBuffer, "image/png")
      await storeImage(fileId, imageStorageKey, ocrText, visionDescription, image.page)
    }

    await updateExtractionStatus(fileId, "completed")
  } catch (error) {
    console.error("Extraction failed:", error)
    await updateExtractionStatus(fileId, "failed")
    throw error
  }
}
