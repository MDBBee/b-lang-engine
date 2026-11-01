import sharp from 'sharp'
import { PDFDocument } from 'pdf-lib'

/**
 * Converts an image buffer to PNG format with max width of 2000px
 */
async function normalizeImageToPng(imageBuffer: Buffer): Promise<Buffer> {
  const image = sharp(imageBuffer)

  // Get metadata to check dimensions
  const metadata = await image.metadata()
  const width = metadata.width || 0

  // Resize if wider than 2000px, maintaining aspect ratio
  if (width > 2000) {
    return await image.resize({ width: 2000 }).png().toBuffer()
  }

  return await image.png().toBuffer()
}

/**
 * Merges multiple images into a single PDF document
 * Each image becomes one page in the PDF
 *
 * @param imageBuffers - Array of image buffers (JPEG, PNG, WebP)
 * @returns PDF buffer containing all images as pages
 */
export async function mergeImagesToPdf(imageBuffers: Buffer[]): Promise<Buffer> {
  if (imageBuffers.length === 0) {
    throw new Error('No images provided')
  }

  // Create a new PDF document
  const pdfDoc = await PDFDocument.create()

  // Convert each image to PNG and add as a page
  for (const imageBuffer of imageBuffers) {
    // Normalize image to PNG format (resize if needed)
    const pngBuffer = await normalizeImageToPng(imageBuffer)

    // Embed the PNG image in the PDF
    const image = await pdfDoc.embedPng(pngBuffer)

    // Get image dimensions
    const { width, height } = image.scale(1)

    // Create a page with the same dimensions as the image
    const page = pdfDoc.addPage([width, height])

    // Draw the image on the page
    page.drawImage(image, {
      x: 0,
      y: 0,
      width,
      height,
    })
  }

  // Save the PDF and return as buffer
  const pdfBytes = await pdfDoc.save()
  return Buffer.from(pdfBytes)
}

/**
 * Checks if a file is an image based on MIME type
 */
export function isImage(mimeType: string): boolean {
  return mimeType.startsWith('image/')
}

/**
 * Gets supported image MIME types
 */
export function getSupportedImageTypes(): string[] {
  return ['image/jpeg', 'image/png', 'image/webp']
}
