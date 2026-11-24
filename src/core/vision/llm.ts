import { createLLMClient, VisionError } from "../llm/client.js"
import { apiKeyFor, getModelList } from "../llm/catalogue.js"
import { logDevelopmentEvent, logLLMResponse } from "../logging.js"

/**
 * The catalogue's first vision-capable model.
 *
 * This was a hardcoded id, which is the hazard the rest of the catalogue code is built
 * to avoid: deleting that row as an admin left captioning pointing at a model the app
 * could no longer call. It also meant the `vision` task existed in LLM_TASKS, with a
 * real capability requirement, while nothing ever queried it.
 *
 * Not the user's generate model: captioning needs vision, which a generate model picked
 * for json_schema output need not have.
 */
async function visionModel(): Promise<string> {
  const [model] = await getModelList("vision")
  if (!model) {
    throw new VisionError(
      "No model in the catalogue can describe images.",
      "VISION_NO_MODEL",
    )
  }
  return model
}

export async function describeImage(imageBuffer: Buffer): Promise<string> {
  const VISION_MODEL = await visionModel()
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
