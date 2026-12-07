import { createWorker, type Worker } from "tesseract.js"
import { env } from "../config.js"

const RESET_THRESHOLD = 500

let worker: Worker | null = null
let jobCount = 0

async function getWorker(): Promise<Worker> {
  if (!worker || jobCount >= RESET_THRESHOLD) {
    if (worker) {
      await worker.terminate().catch(() => {})
    }
    // With OCR_LANG_PATH set the 9 MB model is read from disk and never cached: the
    // image ships it, so there is nothing to fetch and nowhere to write. Unset, this
    // keeps tesseract.js's own default of downloading it from the jsDelivr CDN.
    worker = await createWorker(
      "fin",
      undefined,
      env.OCR_LANG_PATH ? { langPath: env.OCR_LANG_PATH, cacheMethod: "none" } : undefined,
    )
    jobCount = 0
  }
  return worker
}

export async function recognizeText(buffer: Buffer): Promise<string> {
  const w = await getWorker()
  const { data } = await w.recognize(buffer)
  jobCount++
  return data.text
}

export async function terminateOcr(): Promise<void> {
  if (worker) {
    await worker.terminate()
    worker = null
    jobCount = 0
  }
}
