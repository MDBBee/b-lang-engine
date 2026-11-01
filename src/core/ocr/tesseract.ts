import { createWorker, type Worker } from "tesseract.js"

const RESET_THRESHOLD = 500

let worker: Worker | null = null
let jobCount = 0

async function getWorker(): Promise<Worker> {
  if (!worker || jobCount >= RESET_THRESHOLD) {
    if (worker) {
      await worker.terminate().catch(() => {})
    }
    worker = await createWorker("fin")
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
