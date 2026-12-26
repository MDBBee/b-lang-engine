import { LiteParse, models, type ExtractedImage } from "@llamaindex/liteparse"
import { env } from "../config.js"
import { parserWorkers } from "../runtime-tuning.js"

if (process.env.LITEPARSE_MODEL_DIR === "") delete process.env.LITEPARSE_MODEL_DIR

const MODEL = "ocria-nano"

const OCR_BACKEND = "ocria-nano"

const NUM_WORKERS = 1

const PARSE_TIMEOUT_MS = 10 * 60 * 1000

const MIN_IMAGE_PIXELS = 10_000

const MAX_CAPTIONED_IMAGES = 20

export class ExtractError extends Error {
  constructor(
    message: string,
    public code: string,
    public status = 500,
  ) {
    super(message)
    this.name = "ExtractError"
  }
}

export interface ExtractedPage {
  pageNumber: number
  text: string
  markdown: string
  fullPageImage: boolean
}

export interface ExtractedDocument {
  pages: ExtractedPage[]
  images: ExtractedImage[]
}

let parser: LiteParse | null = null

export function modelInstalled(): boolean {
  return models.list().some((m) => m.name === MODEL && m.complete)
}

function getParser(): LiteParse {
  if (!parser) {
    parser = new LiteParse({
      ocrBackend: OCR_BACKEND,
      outputFormat: "markdown",
      imageMode: "off",
      extractImages: true,
      includeComplexity: true,
      quiet: true,
      poolSize: parserWorkers(),
      numWorkers: NUM_WORKERS,
      parseTimeoutMs: PARSE_TIMEOUT_MS,
    })
  }
  return parser
}

export async function extractDocument(buffer: Buffer): Promise<ExtractedDocument> {
  if (!modelInstalled()) {
    throw new ExtractError(
      `The ${MODEL} OCR model is not installed, so documents cannot be extracted. Run \`lit models pull ${MODEL}\`.`,
      "OCR_MODEL_MISSING",
      503,
    )
  }

  const result = await getParser().parse(buffer)

  return {
    pages: result.pages.map((page) => ({
      pageNumber: page.pageNum,
      text: page.text,
      markdown: page.markdown,
      fullPageImage: page.complexity?.fullPageImage ?? false,
    })),
    images: result.images,
  }
}

export function captionableImages(document: ExtractedDocument): ExtractedImage[] {
  const scannedPages = new Set(
    document.pages.filter((page) => page.fullPageImage).map((page) => page.pageNumber),
  )

  return document.images
    .filter((image) => !image.duplicateOf)
    .filter((image) => image.width * image.height >= MIN_IMAGE_PIXELS)
    .filter((image) => !scannedPages.has(image.page))
    .slice(0, MAX_CAPTIONED_IMAGES)
}
