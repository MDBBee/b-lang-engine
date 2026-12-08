import { extractTextItems, extractImages, getDocumentProxy } from "unpdf"
import sharp from "sharp"

export class ParserError extends Error {
  constructor(
    message: string,
    public code: string,
  ) {
    super(message)
    this.name = "ParserError"
  }
}

export interface ExtractedImage {
  pageNumber: number
  imageData: Buffer
}

export interface ParsedDocument {
  markdown: string
  images: ExtractedImage[]
}

interface TextItem {
  str: string
  x: number
  y: number
  width: number
  height: number
  fontSize: number
}

interface TableRow {
  cells: string[]
  y: number
}

interface TableRegion {
  rows: TableRow[]
  columnCount: number
}

export async function parsePdf(buffer: Buffer): Promise<ParsedDocument> {
  try {
    const pdf = await getDocumentProxy(new Uint8Array(buffer))
    const { items: textItemsPerPage } = await extractTextItems(pdf)

    const markdown = buildMarkdownWithTables(textItemsPerPage)

    const images: ExtractedImage[] = []
    const pageCount = pdf.numPages

    for (let pageNum = 1; pageNum <= pageCount; pageNum++) {
      const pageImages = await extractImages(pdf, pageNum)

      for (const img of pageImages) {
        const pngBuffer = await sharp(img.data, {
          raw: {
            width: img.width,
            height: img.height,
            // unpdf 2 always hands back RGBA, four bytes per pixel, and dropped the
            // `channels` field it used to carry because it can no longer vary.
            channels: 4,
          },
        })
          .png()
          .toBuffer()

        images.push({
          pageNumber: pageNum,
          imageData: pngBuffer,
        })
      }
    }

    await pdf.loadingTask.destroy()

    return { markdown, images }
  } catch (error) {
    throw new ParserError(
      `PDF parsing failed: ${error instanceof Error ? error.message : "Unknown error"}`,
      "PDF_PARSE_FAILED",
    )
  }
}

function buildMarkdownWithTables(textItemsPerPage: TextItem[][]): string {
  const pages: string[] = []

  for (const items of textItemsPerPage) {
    if (items.length === 0) continue

    const rows = groupItemsIntoRows(items)
    const tableRegions = detectTableRegions(rows)
    const markdown = buildPageMarkdown(rows, tableRegions)
    pages.push(markdown)
  }

  return pages.join("\n\n---\n\n")
}

function groupItemsIntoRows(items: TextItem[]): TextItem[] {
  const Y_TOLERANCE = 5
  const sorted = [...items].sort((a, b) => b.y - a.y)

  const rows: TextItem[][] = []
  let currentRow: TextItem[] = [sorted[0]]
  let currentY = sorted[0].y

  for (let i = 1; i < sorted.length; i++) {
    const item = sorted[i]
    if (Math.abs(item.y - currentY) <= Y_TOLERANCE) {
      currentRow.push(item)
      currentRow.sort((a, b) => a.x - b.x)
    } else {
      rows.push(currentRow.sort((a, b) => a.x - b.x))
      currentRow = [item]
      currentY = item.y
    }
  }
  rows.push(currentRow.sort((a, b) => a.x - b.x))

  return rows.flatMap((row) => row)
}

function detectTableRegions(items: TextItem[]): TableRegion[] {
  const Y_TOLERANCE = 5
  const sorted = [...items].sort((a, b) => b.y - a.y)

  const rows: TableRow[] = []
  let currentRow: TextItem[] = [sorted[0]]
  let currentY = sorted[0].y

  for (let i = 1; i < sorted.length; i++) {
    const item = sorted[i]
    if (Math.abs(item.y - currentY) <= Y_TOLERANCE) {
      currentRow.push(item)
      currentRow.sort((a, b) => a.x - b.x)
    } else {
      rows.push({ cells: currentRow.map((i) => i.str), y: currentY })
      currentRow = [item]
      currentY = item.y
    }
  }
  rows.push({ cells: currentRow.map((i) => i.str), y: currentY })

  const tableRegions: TableRegion[] = []
  let i = 0

  while (i < rows.length) {
    const row = rows[i]
    const columnCount = row.cells.length

    if (columnCount >= 2) {
      const consecutiveRows: TableRow[] = [row]
      let j = i + 1

      while (j < rows.length && Math.abs(rows[j].cells.length - columnCount) <= 1) {
        consecutiveRows.push(rows[j])
        j++
      }

      if (consecutiveRows.length >= 3) {
        tableRegions.push({ rows: consecutiveRows, columnCount })
        i = j
        continue
      }
    }

    i++
  }

  return tableRegions
}

function buildPageMarkdown(items: TextItem[], tableRegions: TableRegion[]): string {
  const Y_TOLERANCE = 5
  const sorted = [...items].sort((a, b) => b.y - a.y)

  const rows: TextItem[][] = []
  let currentRow: TextItem[] = [sorted[0]]
  let currentY = sorted[0].y

  for (let i = 1; i < sorted.length; i++) {
    const item = sorted[i]
    if (Math.abs(item.y - currentY) <= Y_TOLERANCE) {
      currentRow.push(item)
      currentRow.sort((a, b) => a.x - b.x)
    } else {
      rows.push(currentRow.sort((a, b) => a.x - b.x))
      currentRow = [item]
      currentY = item.y
    }
  }
  rows.push(currentRow.sort((a, b) => a.x - b.x))

  const parts: string[] = []
  let rowIdx = 0

  while (rowIdx < rows.length) {
    const tableRegion = tableRegions.find((t) =>
      t.rows.some((tr) => Math.abs(tr.y - rows[rowIdx][0].y) <= Y_TOLERANCE),
    )

    if (tableRegion) {
      const markdownTable = buildMarkdownTable(tableRegion)
      parts.push(markdownTable)
      rowIdx += tableRegion.rows.length
    } else {
      const rowText = rows[rowIdx].map((i) => i.str).join(" ")
      if (rowText.trim()) {
        parts.push(rowText)
      }
      rowIdx++
    }
  }

  return parts.join("\n\n")
}

function buildMarkdownTable(region: TableRegion): string {
  if (region.rows.length === 0) return ""

  const normalizedCols = region.columnCount
  const lines: string[] = []

  const header = region.rows[0].cells.slice(0, normalizedCols)
  while (header.length < normalizedCols) header.push("")
  lines.push("| " + header.join(" | ") + " |")

  lines.push("|" + Array(normalizedCols).fill(" --- ").join("|") + "|")

  for (let i = 1; i < region.rows.length; i++) {
    const row = region.rows[i].cells.slice(0, normalizedCols)
    while (row.length < normalizedCols) row.push("")
    lines.push("| " + row.join(" | ") + " |")
  }

  return lines.join("\n")
}
