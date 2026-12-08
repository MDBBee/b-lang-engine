import { env } from "../config.js"
import { logDevelopmentEvent } from "../logging.js"

const EMBEDDING_MODEL = "openai/text-embedding-3-small"
const BATCH_SIZE = 100

/**
 * Embed texts with OpenRouter. Returns null when embeddings are unavailable, so
 * callers can fall back instead of failing a whole generation run.
 */
export async function createEmbeddings(texts: string[]): Promise<number[][] | null> {
  if (!env.OPENROUTER_API_KEY || texts.length === 0) return null

  try {
    const vectors: number[][] = []
    for (let offset = 0; offset < texts.length; offset += BATCH_SIZE) {
      const batch = texts.slice(offset, offset + BATCH_SIZE)
      const response = await fetch("https://openrouter.ai/api/v1/embeddings", {
        method: "POST",
        headers: {
          authorization: `Bearer ${env.OPENROUTER_API_KEY}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({ model: EMBEDDING_MODEL, input: batch }),
      })

      if (!response.ok) {
        logDevelopmentEvent("llm.embedding_request_failed", {
          status: response.status,
          model: EMBEDDING_MODEL,
          batchSize: batch.length,
        })
        return null
      }

      const payload = (await response.json()) as {
        data?: { embedding?: number[] }[]
        usage?: unknown
      }
      logDevelopmentEvent("llm.embedding_response", {
        model: EMBEDDING_MODEL,
        batchSize: batch.length,
        vectorCount: payload.data?.length ?? 0,
        usage: payload.usage ?? null,
      })

      if (
        !payload.data ||
        payload.data.length !== batch.length ||
        payload.data.some((item) => !item.embedding)
      ) {
        return null
      }
      vectors.push(...payload.data.map((item) => item.embedding!))
    }
    return vectors
  } catch (error) {
    logDevelopmentEvent("llm.embedding_request_failed", {
      model: EMBEDDING_MODEL,
      error: error instanceof Error ? error.message : String(error),
    })
    return null
  }
}

export function cosineSimilarity(left: number[], right: number[]): number {
  let dot = 0
  let leftMagnitude = 0
  let rightMagnitude = 0
  for (let index = 0; index < left.length; index += 1) {
    dot += left[index] * right[index]
    leftMagnitude += left[index] * left[index]
    rightMagnitude += right[index] * right[index]
  }
  const magnitude = Math.sqrt(leftMagnitude) * Math.sqrt(rightMagnitude)
  return magnitude === 0 ? 0 : dot / magnitude
}
