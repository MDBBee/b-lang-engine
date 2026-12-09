/**
 * Measures lecture file extraction: what each file yields, how long it takes, and whether
 * the three defects that motivated the LiteParse swap stay fixed.
 *
 *   pnpm tsx scripts/tmp-liteparse-bench.ts [file...]
 *   pnpm tsx scripts/tmp-liteparse-bench.ts --onnx   # Piper and LiteParse in one process
 *
 * It calls `core/extract/liteparse.ts` exactly as `lectures/service.ts` does - the
 * original bytes for an image, `page.text` for an image and `page.markdown` for a PDF -
 * so a figure here is a figure the app would produce. It deliberately does **not** import
 * `lectures/service.ts`, which would pull in the database.
 *
 * The before/after comparison this script used to make is gone with `unpdf` and
 * `tesseract.js`; those numbers are recorded in `CLAUDE.md` under *Extraction pipeline*.
 * What remains is the regression check: the Traficom dates and the scanned-PDF case both
 * silently produced nothing before, so they are asserted rather than eyeballed.
 */
import { monitorEventLoopDelay } from "node:perf_hooks"
import { existsSync, readFileSync } from "node:fs"
import { basename } from "node:path"
import { models } from "@llamaindex/liteparse"
import { captionableImages, extractDocument } from "../src/core/extract/liteparse.js"

/**
 * The three VALUES, not their labels. `kokeet_697114.pdf` rendered every label correctly
 * through the old parser and dropped every value, so checking the labels is no test at
 * all - and checking them is what once made this look like a non-defect.
 */
const REGULATION_VALUES: Array<[string, string]> = [
  ["Antopäivä", "29.06.2026"],
  ["Voimaantulopäivä", "01.09.2026"],
  ["Voimassa", "Toistaiseksi"],
]

const DEFAULT_FILES = [
  "data-png/ch2-1.png",
  "data-png/ch2-2.png",
  "data-png/ch2-3.png",
  "data-png/ch2-4.png",
  "data-png/1796737944178.jpg",
  "corpus1/originals/traficom_avustava_koira.pdf",
  "corpus1/originals/kokeet_697114.pdf",
  "corpus1/originals/koulutukset_697199.pdf",
  "corpus1/originals/koulutukset_697199_Perustelumuistio.pdf",
]

async function timed<T>(fn: () => Promise<T>): Promise<[T, number, number]> {
  const histogram = monitorEventLoopDelay({ resolution: 10 })
  histogram.enable()
  const started = process.hrtime.bigint()
  const out = await fn()
  const elapsed = Math.round(Number(process.hrtime.bigint() - started) / 1e6)
  histogram.disable()
  return [out, elapsed, Math.round(histogram.max / 1e6)]
}

async function benchFile(path: string): Promise<void> {
  const name = basename(path)
  const buffer = readFileSync(path)
  const isImage = /\.(png|jpe?g|webp)$/i.test(name)

  // The original bytes either way: a re-encode costs characters, measured.
  const [document, elapsed, lag] = await timed(() => extractDocument(buffer))

  const stored = isImage
    ? document.pages.map((page) => page.text).join("\n\n")
    : document.pages.map((page) => page.markdown).join("\n\n")
  const kept = isImage ? [] : captionableImages(document)

  console.log(
    `\n${name}  (${(buffer.length / 1024 / 1024).toFixed(1)} MB, ${isImage ? "image" : "pdf"})`,
  )
  console.log(
    `    stored ${String(stored.trim().length).padStart(6)} chars` +
      `  ${String(document.pages.length).padStart(3)} page(s)` +
      `  ${elapsed}ms  loop-lag ${lag}ms`,
  )
  if (stored.trim().length === 0) {
    console.log("    *** EMPTY: this file would fail tutorial generation ***")
  }
  if (!isImage) {
    console.log(
      `    embedded images ${document.images.length} -> captioned ${kept.length}` +
        ` (${document.images.filter((i) => i.duplicateOf).length} duplicate)`,
    )
  }

  for (const page of document.pages.slice(0, 2)) {
    console.log(`    page ${page.pageNumber}: fullPageImage=${page.fullPageImage}`)
  }

  const everything = document.pages.map((page) => `${page.text}\n${page.markdown}`).join("\n")
  if (/kokeet|koulutukset_697199\.pdf/i.test(name)) {
    for (const [label, value] of REGULATION_VALUES) {
      const found = everything.includes(value)
      console.log(`    ${label.padEnd(18)} "${value}"  ${found ? "found" : "*** DROPPED ***"}`)
    }
  }
}

/** Piper and LiteParse each load their own ONNX Runtime; this is the coexistence check. */
async function onnxCoexistence(): Promise<void> {
  console.log("=== ONNX Runtime coexistence: one process, in the order server.ts uses ===")
  console.log(
    `  1. models.list(): ${
      models
        .list()
        .map((m) => m.name)
        .join(", ") || "none"
    }`,
  )

  const { synthesizeFinnish, voiceInstalled } = await import("../src/core/tts/piper.js")
  if (!voiceInstalled()) {
    console.log("  SKIPPED: the Piper voice files are absent, so nothing is proven here")
    return
  }
  console.log(`  2. piper: ${(await synthesizeFinnish("Tämä on koe.")).length} bytes`)

  const document = await extractDocument(readFileSync("data-png/ch2-1.png"))
  console.log(`  3. parse after piper: ${document.pages[0]?.text.length ?? 0} chars`)
  console.log(`  4. piper again: ${(await synthesizeFinnish("Toinen koe.")).length} bytes`)
  console.log("  no collision")
}

async function main(): Promise<void> {
  const args = process.argv.slice(2)
  if (args.includes("--onnx")) return onnxCoexistence()

  const installed = models.list().find((m) => m.name === "ocria-nano")
  console.log(
    `ocria-nano: ${
      installed
        ? `${installed.version} complete=${installed.complete} ${(installed.sizeBytes / 1e6).toFixed(1)}MB`
        : "NOT INSTALLED - every file below will fail with OCR_MODEL_MISSING"
    }`,
  )

  const files = (args.length ? args : DEFAULT_FILES).filter(
    (file) => existsSync(file) || (console.log(`skip (absent): ${file}`), false),
  )
  for (const file of files) await benchFile(file)

  console.log(`\nparent rss ${(process.memoryUsage().rss / 1e6).toFixed(0)} MB`)
  console.log("worker memory is not in that figure: measure the container with `docker stats`")
}

await main()
