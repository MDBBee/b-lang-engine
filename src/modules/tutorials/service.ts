import { eq, and } from "drizzle-orm"
import { db } from "../../core/database/index.js"
import {
  lectures,
  lectureFiles,
  lectureImages,
  tutorials,
} from "../../core/database/schema.js"
import { createLLMClient, LLMError } from "../../core/llm/client.js"
import { logDevelopmentEvent, logLLMResponse } from "../../core/logging.js"
import { isRateLimitError } from "../../core/llm/models.js"
import { apiKeyFor, getModelList } from "../../core/llm/catalogue.js"
import type { Response } from "express"

export class TutorialError extends Error {
  constructor(
    message: string,
    public code: string,
    public status: number = 400
  ) {
    super(message)
    this.name = "TutorialError"
  }
}

const MAX_INPUT_TOKENS = 100000

export async function verifyLectureOwnership(
  userId: string,
  lectureId: string
): Promise<boolean> {
  const [lecture] = await db
    .select()
    .from(lectures)
    .where(eq(lectures.id, lectureId))
    .limit(1)
  return lecture?.userId === userId
}

export async function getTutorial(lectureId: string, userId: string) {
  const owned = await verifyLectureOwnership(userId, lectureId)
  if (!owned) return null

  const [tutorial] = await db
    .select()
    .from(tutorials)
    .where(eq(tutorials.lectureId, lectureId))
    .limit(1)

  return tutorial || null
}

export async function updateTutorialContent(
  lectureId: string,
  userId: string,
  content: string
) {
  const owned = await verifyLectureOwnership(userId, lectureId)
  if (!owned) throw new TutorialError("Lecture not found", "LECTURE_NOT_FOUND", 404)

  const [existing] = await db
    .select()
    .from(tutorials)
    .where(eq(tutorials.lectureId, lectureId))
    .limit(1)

  if (!existing) throw new TutorialError("Tutorial not found", "TUTORIAL_NOT_FOUND", 404)

  const [updated] = await db
    .update(tutorials)
    .set({ content, generatedAt: new Date() })
    .where(eq(tutorials.lectureId, lectureId))
    .returning()

  return updated
}

export async function collectLectureContent(lectureId: string): Promise<{
  lectureName: string
  extractedText: string[]
  imageDescriptions: Array<{ ocrText: string | null; visionDescription: string | null }>
}> {
  const [lecture] = await db
    .select()
    .from(lectures)
    .where(eq(lectures.id, lectureId))
    .limit(1)

  if (!lecture) throw new TutorialError("Lecture not found", "LECTURE_NOT_FOUND", 404)

  const files = await db
    .select()
    .from(lectureFiles)
    .where(eq(lectureFiles.lectureId, lectureId))

  if (files.length === 0) {
    throw new TutorialError("No files in lecture", "TUTORIAL_NO_FILES", 400)
  }

  const incomplete = files.filter((f) => f.extractionStatus !== "completed")
  if (incomplete.length > 0) {
    throw new TutorialError(
      "Some files are still being extracted",
      "TUTORIAL_EXTRACTION_PENDING"
    )
  }

  const extractedText = files
    .map((f) => f.extractedText)
    .filter((t): t is string => t !== null && t.length > 0)

  if (extractedText.length === 0) {
    throw new TutorialError("No extracted text available", "TUTORIAL_NO_CONTENT")
  }

  const imageDescriptions: Array<{ ocrText: string | null; visionDescription: string | null }> = []
  for (const file of files) {
    const images = await db
      .select()
      .from(lectureImages)
      .where(eq(lectureImages.lectureFileId, file.id))
    imageDescriptions.push(...images)
  }

  return {
    lectureName: lecture.name,
    extractedText,
    imageDescriptions,
  }
}

export function buildTutorialPrompt(content: {
  lectureName: string
  extractedText: string[]
  imageDescriptions: Array<{ ocrText: string | null; visionDescription: string | null }>
}): string {
  const parts = [
    `Lecture: ${content.lectureName}`,
    "",
    "=== EXTRACTED CONTENT ===",
    ...content.extractedText,
  ]

  if (content.imageDescriptions.length > 0) {
    parts.push("", "=== IMAGE DESCRIPTION ===")
    for (const img of content.imageDescriptions) {
      if (img.ocrText) parts.push(`OCR: ${img.ocrText}`)
      if (img.visionDescription) parts.push(`Description: ${img.visionDescription}`)
      parts.push("---")
    }
  }

  return parts.join("\n")
}

export async function generateTutorialWithFallback(
  lectureId: string,
  userId: string,
  res: Response
): Promise<void> {
  const owned = await verifyLectureOwnership(userId, lectureId)
  if (!owned) throw new TutorialError("Lecture not found", "LECTURE_NOT_FOUND", 404)

  const content = await collectLectureContent(lectureId)
  const fullContent = buildTutorialPrompt(content)

  const estimatedTokens = Math.ceil(fullContent.length / 4)
  if (estimatedTokens > MAX_INPUT_TOKENS) {
    throw new TutorialError(
      `Content too large (${estimatedTokens} tokens). Reduce file count.`,
      "TUTORIAL_CONTENT_TOO_LARGE"
    )
  }

  const models = await getModelList("tutorial")

  res.setHeader("Content-Type", "text/event-stream")
  res.setHeader("Cache-Control", "no-cache")
  res.setHeader("Connection", "keep-alive")

  res.write(`event: progress\ndata: ${JSON.stringify({ stage: "collecting" })}\n\n`)

  let lastError: Error | null = null

  for (const model of models) {
    try {
      res.write(
        `event: progress\ndata: ${JSON.stringify({ stage: "generating", model })}\n\n`
      )

      const client = createLLMClient(await apiKeyFor(model))
      const result = await streamTutorialGeneration(client, model, fullContent, res)

      const [existing] = await db
        .select()
        .from(tutorials)
        .where(eq(tutorials.lectureId, lectureId))
        .limit(1)

      const previousContent = existing?.content || null

      let tutorial
      if (existing) {
        ;[tutorial] = await db
          .update(tutorials)
          .set({
            content: result.fullContent,
            previousContent,
            generatedAt: new Date(),
          })
          .where(eq(tutorials.lectureId, lectureId))
          .returning()
      } else {
        ;[tutorial] = await db
          .insert(tutorials)
          .values({
            lectureId,
            content: result.fullContent,
            previousContent: null,
          })
          .returning()
      }

      res.write(
        `event: done\ndata: ${JSON.stringify({ tutorial })}\n\n`
      )
      res.end()
      return
    } catch (error) {
      lastError = error instanceof Error ? error : new Error(String(error))
      logDevelopmentEvent("llm.request_failed", {
        operation: "tutorial.generate",
        model,
        error: lastError.message,
      })

      if (isRateLimitError(error)) {
        res.write(
          `event: warning\ndata: ${JSON.stringify({
            message: `Model ${model} rate limited, trying next...`,
          })}\n\n`
        )
        continue
      }

      if (isTransientError(error)) {
        res.write(
          `event: warning\ndata: ${JSON.stringify({
            message: `Model ${model} error, trying next...`,
          })}\n\n`
        )
        continue
      }

      throw error
    }
  }

  const errorCode = isRateLimitError(lastError)
    ? "TUTORIAL_RATE_LIMITED"
    : "TUTORIAL_GENERATION_FAILED"

  res.write(
    `event: error\ndata: ${JSON.stringify({
      code: errorCode,
      message: "All models failed",
      retryable: true,
    })}\n\n`
  )
  res.end()
}

async function streamTutorialGeneration(
  client: ReturnType<typeof createLLMClient>,
  model: string,
  userContent: string,
  res: Response
): Promise<{ fullContent: string }> {
  const stream = await client.chat.completions.create({
    model,
    messages: [
      {
        role: "system",
        content: `You are a Finnish language tutor. Generate a comprehensive tutorial in markdown format based on the provided lecture content. Structure it for learning with clear sections, examples, and explanations. Preserve any tables from the source material. Output in Finnish with English translations for key terms.`,
      },
      {
        role: "user",
        content: userContent,
      },
    ],
    stream: true,
    max_tokens: 4000,
  })

  let fullContent = ""
  let responseId: string | null = null
  let finishReason: string | null = null

  try {
    for await (const chunk of stream) {
      responseId = chunk.id || responseId
      finishReason = chunk.choices[0]?.finish_reason ?? finishReason
      const content = chunk.choices[0]?.delta?.content
      if (content) {
        fullContent += content
        res.write(
          `event: content\ndata: ${JSON.stringify({ chunk: content })}\n\n`
        )
      }
    }
  } catch (error) {
    logLLMResponse({
      operation: "tutorial.generate",
      model,
      responseId,
      finishReason,
      content: fullContent,
      partial: true,
      error: error instanceof Error ? error.message : String(error),
    })
    throw error
  }

  logLLMResponse({
    operation: "tutorial.generate",
    model,
    responseId,
    finishReason,
    content: fullContent,
  })

  if (!fullContent) {
    throw new LLMError("No content generated", "TUTORIAL_EMPTY_RESPONSE")
  }

  return { fullContent }
}

function isTransientError(error: unknown): boolean {
  if (error && typeof error === "object") {
    const status = (error as { status?: number }).status
    if (status && status >= 500) return true
  }
  return false
}
