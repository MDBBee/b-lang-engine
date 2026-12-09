import { and, desc, eq, exists, or, sql } from "drizzle-orm"
import { db } from "../../core/database/index.js"
import {
  lectures,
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
  deleteFile as s3Delete,
  downloadBuffer,
  uploadBuffer,
  getFileUrl,
} from "../../core/storage/s3.js"
import { captionableImages, extractDocument } from "../../core/extract/liteparse.js"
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

/**
 * The lectures this user can open: their own, plus whatever an admin has shared.
 *
 * Carries three derived flags so the library card can explain itself instead of showing
 * an entry that merely looks empty:
 *
 * - `hasTutorial` — whether a lesson exists at all. An `exists` subquery rather than a
 *   join, so nothing can duplicate a card, and `tutorials.content` is never read: it is
 *   the largest column in the database and no card shows it.
 * - `hasFailedFiles` — an upload whose extraction failed. That one is a dead end on its
 *   own: generation stays disabled while any file is not `completed`, so without this the
 *   card would say "finish processing" for ever.
 * - `generationError` — **only on the viewer's own lectures.** A shared lecture belongs to
 *   an admin, and its failure text is the provider's own message; handing that to every
 *   student would leak how the app is configured and whose key ran out.
 */
export async function getUserLectures(userId: string) {
  return (
    db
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
        // Private sharing, both directions. Each is an accepted share only, so a pending
        // offer never labels the content — that lives in the Shared content dialog.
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
      // Three ways a lecture reaches this list: it is theirs, an admin published it to
      // everybody, or somebody handed it to them privately and they accepted.
      .where(
        or(
          eq(lectures.userId, userId),
          eq(lectures.isDefault, true),
          lectureSharedWith(userId, lectures.id),
        ),
      )
      .orderBy(desc(lectures.createdAt))
  )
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

      // Signed fresh on every read, exactly as the extracted images above are. A URL
      // cannot be stored: it expires, which is why the `fileUrls` column is no use for
      // opening a file. Null while the upload is unfinished — there is no object yet.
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
  const [lecture] = await db.select().from(lectures).where(eq(lectures.id, lectureId)).limit(1)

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
/**
 * Removes an object, and says so when it cannot.
 *
 * Deletion must not block the database delete — an object that is already gone, or a
 * transient S3 failure, should not leave the user unable to remove their own lecture. But
 * the failure was previously swallowed by a bare `.catch(() => {})`, so objects could be
 * orphaned in the bucket indefinitely with nothing anywhere saying it had happened.
 */
async function forgetObject(key: string, context: string): Promise<void> {
  try {
    await s3Delete(key)
  } catch (error) {
    console.error(
      `[lectures] could not delete ${context} object "${key}":`,
      error instanceof Error ? error.message : error,
    )
  }
}

export async function purgeLecture(lectureId: string) {
  const files = await db.select().from(lectureFiles).where(eq(lectureFiles.lectureId, lectureId))

  for (const file of files) {
    await forgetObject(file.storageKey, "lecture file")

    const images = await db
      .select()
      .from(lectureImages)
      .where(eq(lectureImages.lectureFileId, file.id))

    for (const img of images) {
      // Holds a storage key, despite the column name.
      await forgetObject(img.imageUrl, "lecture image")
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

  await forgetObject(file.storageKey, "lecture file")
  for (const img of images) {
    // Holds a storage key, despite the column name.
    await forgetObject(img.imageUrl, "lecture image")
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
      // The original bytes, never a re-encode. Converting to PNG first costs accuracy:
      // measured 1108 -> 1018 characters on a phone photo and 1494 -> 1433 on a webp,
      // because the re-encode drops the density the raster was tagged with. PNG input is
      // unaffected either way, which is what made this easy to miss. All three formats
      // the upload allowlist accepts parse natively, webp included.
      //
      // `text`, not `markdown`: a two-column vocabulary page reflows into prose as
      // markdown and stays aligned as text. A PDF wants the opposite, below.
      const document = await extractDocument(buffer)
      const ocrText = document.pages.map((page) => page.text).join("\n\n")
      // describeImage alone needs PNG, because it builds a `data:image/png` URL.
      const pngBuffer = await sharp(buffer).png().toBuffer()
      const visionDescription = await describeImageSafe(pngBuffer)
      // The fallback is load-bearing: a photograph carrying no text OCRs to nothing, and
      // an empty `extractedText` on a lecture's only file fails generation outright.
      const extractedText = ocrText.trim() || visionDescription.trim()

      await updateExtractedText(fileId, extractedText)
      await storeImage(fileId, storageKey, ocrText, visionDescription, 1)
      await updateExtractionStatus(fileId, "completed")
      return
    }

    // Text and Markdown need no extraction: the file is already the text. Decoded here
    // rather than handed to the parser below, which is what every non-image file would
    // otherwise reach.
    if (/\.(txt|md|markdown)$/i.test(title)) {
      // Editors on Windows prepend a byte-order mark, which would otherwise show up as
      // a stray character at the top of the lesson.
      const text = buffer.toString("utf8").replace(/^﻿/, "")

      await updateExtractedText(fileId, text)
      await updateExtractionStatus(fileId, "completed")
      return
    }

    const document = await extractDocument(buffer)

    // Markdown here, because a multi-column page reflows correctly as markdown and
    // splices its columns together as plain text.
    await updateExtractedText(fileId, document.pages.map((page) => page.markdown).join("\n\n"))

    for (const image of captionableImages(document)) {
      // Between images, not mid-image: each one is an OCR pass plus a vision call, so this
      // is where a cancelled job can actually stop. Thrown rather than returned, because
      // the queue reads a throw plus an aborted signal as "cancelled" — returning would
      // record the extraction as finished with images still unread.
      if (signal?.aborted) throw new Error("Extraction cancelled")

      // An embedded raster keeps its own encoding - jpg as often as png - while both the
      // upload and describeImage state PNG. The OCR pass below reads the original bytes
      // for the same reason the image branch above does.
      const pngBuffer = await sharp(image.bytes).png().toBuffer()
      const imageStorageKey = `${storageKey}/images/${crypto.randomUUID().slice(0, 8)}.png`
      await uploadBuffer(imageStorageKey, pngBuffer, "image/png")

      const imageDocument = await extractDocument(image.bytes)
      const ocrText = imageDocument.pages
        .map((page) => page.text)
        .join(" ")
        .trim()
      const visionDescription = await describeImageSafe(pngBuffer)

      await storeImage(fileId, imageStorageKey, ocrText, visionDescription, image.page)
    }

    await updateExtractionStatus(fileId, "completed")
  } catch (error) {
    console.error("Extraction failed:", error)
    await updateExtractionStatus(fileId, "failed")
    throw error
  }
}
