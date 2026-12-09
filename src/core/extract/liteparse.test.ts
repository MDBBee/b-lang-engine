import { describe, expect, it } from "vitest"
import { captionableImages, type ExtractedDocument } from "./liteparse.js"
import type { ExtractedImage } from "@llamaindex/liteparse"

function image(
  over: Partial<ExtractedImage> & Pick<ExtractedImage, "id" | "page">,
): ExtractedImage {
  return {
    name: `img_${over.id}.png`,
    bbox: { x: 0, y: 0, width: 200, height: 200 },
    width: 500,
    height: 500,
    rotation: 0,
    format: "png",
    bytes: Buffer.alloc(0),
    ...over,
  }
}

function document(
  images: ExtractedImage[],
  scannedPages: number[] = [],
  pageCount = 3,
): ExtractedDocument {
  return {
    pages: Array.from({ length: pageCount }, (_, i) => ({
      pageNumber: i + 1,
      text: "",
      markdown: "",
      fullPageImage: scannedPages.includes(i + 1),
    })),
    images,
  }
}

describe("captionableImages", () => {
  it("keeps one copy of a repeated masthead", () => {
    // kokeet_697114.pdf: 7 embedded rasters, 6 of them the same logo. The path this
    // replaces made seven paid vision calls.
    const kept = captionableImages(
      document([
        image({ id: "p1_1", page: 1 }),
        image({ id: "p2_1", page: 2, duplicateOf: "p1_1" }),
        image({ id: "p3_1", page: 3, duplicateOf: "p1_1" }),
      ]),
    )

    expect(kept.map((i) => i.id)).toEqual(["p1_1"])
  })

  it("skips an image too small to be content", () => {
    const kept = captionableImages(
      document([image({ id: "rule", page: 1, width: 400, height: 2 })]),
    )

    expect(kept).toEqual([])
  })

  it("skips a raster on a page that is itself one big scan", () => {
    // Its text is already in that page's own text, so captioning it pays twice.
    const kept = captionableImages(
      document([image({ id: "p2_1", page: 2 }), image({ id: "p3_1", page: 3 })], [2]),
    )

    expect(kept.map((i) => i.id)).toEqual(["p3_1"])
  })

  it("keeps a large photograph, which covers most of its page but is not the page", () => {
    // Measured on traficom_avustava_koira.pdf: the page-1 photo covers 71% of the page
    // and is genuine content. A bbox ratio would have discarded it; fullPageImage is
    // false there, which is why that is the signal used.
    const photo = image({
      id: "p1_1",
      page: 1,
      width: 1463,
      height: 1458,
      bbox: { x: 0, y: 0, width: 500, height: 600 },
    })

    expect(captionableImages(document([photo])).map((i) => i.id)).toEqual(["p1_1"])
  })

  it("stops at the per-file cap", () => {
    const many = Array.from({ length: 30 }, (_, i) => image({ id: `p1_${i}`, page: 1 }))

    expect(captionableImages(document(many))).toHaveLength(20)
  })
})
