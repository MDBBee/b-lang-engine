import { and, eq, inArray } from "drizzle-orm"
import { db } from "../../core/database/index.js"
import { lectureFiles, lectureImages } from "../../core/database/schema.js"
import { downloadBuffer, uploadBuffer } from "../../core/storage/s3.js"
import { captionableImages, extractDocument } from "../../core/extract/liteparse.js"
import { describeImage } from "../../core/vision/llm.js"
import crypto from "node:crypto"
import sharp from "sharp"

async function describeImageSafe(buffer: Buffer): Promise<string> {
  try {
    return await describeImage(buffer)
  } catch (error) {
    console.warn("describeImage failed; using empty caption:", error)
    return ""
  }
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
