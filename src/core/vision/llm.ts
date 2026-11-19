import { createLLMClient, VisionError } from "../llm/client.js"
import { apiKeyFor } from "../llm/catalogue.js"
import { logDevelopmentEvent, logLLMResponse } from "../logging.js"

const VISION_MODEL = "nvidia/nemotron-3.5-super-vl:free"

export async function describeImage(imageBuffer: Buffer): Promise<string> {
  const openai = createLLMClient(await apiKeyFor(VISION_MODEL))

  const base64 = imageBuffer.toString("base64")
  const dataUrl = `data:image/png;base64,${base64}`

  try {
    const response = await openai.chat.completions.create({
      model: VISION_MODEL,
      messages: [
        {
          role: "user",
          content: [
            {
              type: "text",
              text: "Describe this image in detail. What does it show? Include any text visible in the image.",
            },
            {
              type: "image_url",
              image_url: { url: dataUrl },
            },
          ],
        },
      ],
      max_tokens: 500,
    })

    const content = response.choices[0]?.message?.content ?? null
    logLLMResponse({
      operation: "vision.describe_image",
      model: response.model,
      responseId: response.id,
      finishReason: response.choices[0]?.finish_reason ?? null,
      usage: response.usage,
      content,
    })
    return content || "No description available"
  } catch (error) {
    logDevelopmentEvent("llm.request_failed", {
      operation: "vision.describe_image",
      model: VISION_MODEL,
      error: error instanceof Error ? error.message : String(error),
    })
    throw new VisionError(
      `Vision API failed: ${error instanceof Error ? error.message : "Unknown error"}`,
      "VISION_API_FAILED"
    )
  }
}
