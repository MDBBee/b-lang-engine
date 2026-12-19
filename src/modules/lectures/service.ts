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
import { lectureAudioKeyFor, playbackUrl, storeFinnishAudio } from "../../core/tts/cache.js"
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
      // everybody, or somebody handed it to them privately and they accepted. The taxi
      // study lecture is `isDefault` too but is not an ordinary lecture, so it is kept out
      // — it has its own entry point under /app/taxi-exam.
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

/**
 * A playable URL for one Finnish word or phrase from this lecture, synthesised on the
 * first ask and reused on every later one.
 *
 * Stored under the LECTURE's own prefix rather than the app-wide content-addressed cache,
 * and written down in `lecture_audio` so `purgeLecture` can delete it. See
 * `lectureAudioKeyFor` for why sharing the cache would make that deletion unsafe.
 *
 * Read access, not ownership: the vocabulary of a public or privately-shared lecture has
 * to be audible to the person reading it. The audio still belongs to the lecture, so a
 * reader's listening fills the owner's prefix - which is correct, since the owner's
 * deletion is what clears it.
 */
export async function speakLectureVocabulary(
  userId: string,
  lectureId: string,
  text: string,
): Promise<{ url: string }> {
  if (!(await verifyLectureAccess(userId, lectureId))) {
    throw new LectureError("Lecture not found", "LECTURE_NOT_FOUND", 404)
  }

  const voice = await ttsVoiceFor(userId)
  const key = lectureAudioKeyFor(lectureId, text, voice)

  // BEFORE the upload, not after, because the row is the only record the object exists:
  // the bucket cannot be listed, so an upload whose row never landed is an object nothing
  // can ever find or delete. Writing first fails the harmless way round - an insert that
  // is refused (no table yet, or the lecture deleted mid-request) costs no synthesis, and
  // a synthesis that then fails leaves a row naming a key that was never uploaded, which
  // `purgeLecture` hands to `forgetFile`, and that logs rather than throwing.
  //
  // Conflicts are ignored because the key already hashes the text and the voice, so a
  // second ask for the same word is the same object and wants no second row.
  await db.insert(lectureAudio).values({ lectureId, storageKey: key }).onConflictDoNothing()

  await storeFinnishAudio(text, voice, key)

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
 * Every S3 key behind this user's own lectures.
 *
 * For `users/service.ts`, which deletes a user's lectures with one statement rather than
 * through `purgeLecture`, and so needs the keys read out before the rows that name them
 * disappear. Shared lectures are **excluded**: that delete hands `isDefault` content to
 * the admin doing it, so those objects have to survive.
 *
 * The bucket has no `s3:ListBucket`, so a key not read here is an object nothing can ever
 * find again.
 */
export async function userLectureObjectKeys(userId: string): Promise<string[]> {
  const owned = await db
    .select({ id: lectures.id })
    .from(lectures)
    .where(and(eq(lectures.userId, userId), eq(lectures.isDefault, false)))
  if (owned.length === 0) return []

  const lectureIds = owned.map((lecture) => lecture.id)

  // Read before the files, and NOT behind their early return below: a lecture whose
  // vocabulary has been listened to but which holds no uploaded file - a scenario lesson -
  // still owns audio, and returning `[]` there would strand every object it made.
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

  // Holds a storage key, despite the column name.
  return [
    ...files.map((file) => file.storageKey),
    ...images.map((image) => image.imageUrl),
    ...audioKeys,
  ]
}

export async function purgeLecture(lectureId: string) {
  // The vocabulary recordings go with it. They are lecture-scoped keys
  // (`lectureAudioKeyFor`), never the shared content-addressed ones, so nothing else in
  // the app is pointing at them.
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
      // Holds a storage key, despite the column name.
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
    // Holds a storage key, despite the column name.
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

      const imageDocument = await extractDocument(image.bytes)
      const ocrText = imageDocument.pages
        .map((page) => page.text)
        .join(" ")
        .trim()
      const visionDescription = await describeImageSafe(pngBuffer)

      // Uploaded last, immediately before the row that names it. The upload used to come
      // first, with an OCR pass and a vision call — seconds each — in between: a cancelled
      // job or a failed call in that window left an object in a bucket that cannot be
      // listed, so nothing could ever find it again. Neither step needs the object, only
      // the buffer, so the order costs nothing. What remains is an upload that succeeds and
      // an insert that does not, which is as small as this window gets without a
      // transaction S3 cannot join.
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
