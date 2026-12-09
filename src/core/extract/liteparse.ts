import { LiteParse, models, type ExtractedImage } from "@llamaindex/liteparse"
import { env } from "../config.js"
import { parserWorkers } from "../runtime-tuning.js"

/**
 * Document extraction: text, layout, tables and embedded images in one call.
 *
 * Replaces `core/pdf/parser.ts` (unpdf plus hand-rolled row grouping) and
 * `core/ocr/tesseract.ts` together, because two of the three defects this fixes are
 * parsing defects rather than OCR defects — measured with `scripts/tmp-liteparse-bench.ts`:
 *
 *   - a scanned PDF yielded 0 characters through unpdf, so `extractedText` was empty and
 *     tutorial generation failed with TUTORIAL_NO_CONTENT after paying for every OCR pass
 *     and vision call. It yields 2254 characters here.
 *   - `kokeet_697114.pdf` renders the labels `Antopäivä:`, `Voimaantulopäivä:` and
 *     `Voimassa:` through the old path with **empty values**. All three dates come back.
 */

/**
 * An empty `LITEPARSE_MODEL_DIR` is worse than an unset one, so it is removed here.
 *
 * The parser reads the variable natively and, set to "", searches that empty path instead
 * of falling back to its default location - measured: `models.list()` returns `[]`, so
 * `modelInstalled()` is false and every upload fails. `compose.dev.yaml` loads
 * `b-lang-engine/.env` through `env_file`, whose values override the image's own ENV, so a
 * blank line in that file would switch extraction off in a container that ships the model.
 * `.env.example` therefore keeps the variable commented out rather than empty, and this
 * line is the belt to that braces.
 */
if (process.env.LITEPARSE_MODEL_DIR === "") delete process.env.LITEPARSE_MODEL_DIR

const MODEL = "ocria-nano"

/**
 * Never left to default. The documented default is "ocria-nano once pulled, else
 * tesseract", so an image missing the model weights would silently fall back to the
 * engine this replaces and reintroduce every defect above. Naming it is the guard.
 */
const OCR_BACKEND = "ocria-nano"

/**
 * Parsing runs in worker processes, so the model never blocks the event loop — the
 * `piper.ts` lesson, where the synchronous call stalled it for 6931ms. Measured here:
 * 17-25ms worst-case lag per parse, against 43ms for the unpdf path it replaced.
 *
 * `LITEPARSE_POOL_SIZE` carries the memory reasoning and defaults to 1; it is the real
 * ceiling on concurrent extraction, so the `ocr` lane's 3 only decides how many wait.
 * A job that waits is not at risk of a spurious timeout: `parseTimeoutMs` bounds the
 * parse itself and not the wait (`dist/lib.js#ParserPool.parse`).
 *
 * `numWorkers` is the threads *inside* one worker, and it is stated because the
 * documentation's figure is 4 while the code's default is 1 — 4 would multiply against
 * the pool. Pool mode is not required for safety: Piper's ONNX Runtime and this one were
 * proven to coexist in a single process (`scripts/tmp-liteparse-bench.ts --onnx`).
 */
const NUM_WORKERS = 1

/**
 * A deadline the old path never had. Measured: 2.0s for a one-page scan and 4.4s for a
 * 6-8 page PDF, so a 200-page upload is minutes rather than tens of minutes. Ten is well
 * clear of any legitimate document and still bounds a pathological one.
 */
const PARSE_TIMEOUT_MS = 10 * 60 * 1000

/** Captioning floor: below this an image is a rule, a bullet or a spacer. */
const MIN_IMAGE_PIXELS = 10_000

/**
 * Captioning ceiling per file. The path this replaces had none — it captioned every
 * embedded image, so a decoration-heavy PDF billed one paid vision call per decoration.
 */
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
  /** Reading order, column-aware. What the image branch stores. */
  text: string
  /** Headings, lists and tables. What the PDF branch stores. */
  markdown: string
  /** A single raster covers the page: the page *is* the image, already read above. */
  fullPageImage: boolean
}

export interface ExtractedDocument {
  pages: ExtractedPage[]
  /** Embedded rasters, deduplicated by the parser. Empty for an image input. */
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
      // Both `text` and `markdown` are populated only under "markdown"; under "json" or
      // "text" the markdown field comes back empty. The two branches store different
      // fields of the same single parse, so this is required by both of them.
      outputFormat: "markdown",
      // The default is "placeholder", which writes `![](img_p1_1.png)` markers into the
      // markdown — and that markdown becomes `extractedText` and reaches the tutorial
      // prompt. Captioning in place is a later change; here the markers are noise.
      imageMode: "off",
      extractImages: true,
      // Attaches `page.complexity`, which carries `fullPageImage`. Off by default.
      includeComplexity: true,
      // Otherwise the parser prints `[liteparse] ocr: 2824ms` to stdout, bypassing
      // `core/logging.ts`.
      quiet: true,
      // Via `runtime-tuning` rather than `env` directly, so an admin's saved value is
      // honoured. The parser is cached below, so whichever number is in force when the
      // first document arrives is the number for the life of the process.
      poolSize: parserWorkers(),
      numWorkers: NUM_WORKERS,
      parseTimeoutMs: PARSE_TIMEOUT_MS,
    })
  }
  return parser
}

/**
 * Parse one document. PDFs, images and the office formats LibreOffice can convert all
 * arrive here as bytes; the parser sniffs the format, so no filename is needed.
 *
 * The model check is here rather than at boot deliberately. Refusing to start the engine
 * over a missing OCR model would take down authentication, tests and taxi-exam with it;
 * `voiceInstalled()` is checked inside the Piper branch for the same reason. `server.ts`
 * warns at boot, which gives the early notice without the blast radius.
 */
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

/**
 * The embedded images worth an OCR pass and a paid vision call.
 *
 * Measured on `kokeet_697114.pdf`: 7 embedded rasters, 6 of them the same masthead, so
 * the old path made seven vision calls where one will do. `traficom_avustava_koira.pdf`
 * repeats a logo across two pages the same way.
 */
export function captionableImages(document: ExtractedDocument): ExtractedImage[] {
  const scannedPages = new Set(
    document.pages.filter((page) => page.fullPageImage).map((page) => page.pageNumber),
  )

  return (
    document.images
      .filter((image) => !image.duplicateOf)
      .filter((image) => image.width * image.height >= MIN_IMAGE_PIXELS)
      // A full-page raster is the page, and its text is already in the page's own text.
      // The parser appears to withhold such rasters from `images` anyway — a one-page scan
      // reported none — so this is about not paying twice if it ever hands one over.
      .filter((image) => !scannedPages.has(image.page))
      .slice(0, MAX_CAPTIONED_IMAGES)
  )
}
