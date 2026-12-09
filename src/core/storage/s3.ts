import {
  S3Client,
  PutObjectCommand,
  GetObjectCommand,
  DeleteObjectCommand,
  HeadObjectCommand,
  S3ServiceException,
} from "@aws-sdk/client-s3"
import { getSignedUrl } from "@aws-sdk/s3-request-presigner"
import { env } from "../config.js"

export class StorageError extends Error {
  constructor(
    message: string,
    public code: string,
    public statusCode?: number,
  ) {
    super(message)
    this.name = "StorageError"
  }
}

const s3Client = new S3Client({
  region: env.AWS_REGION!,
  credentials: {
    accessKeyId: env.AWS_ACCESS_KEY_ID!,
    secretAccessKey: env.AWS_SECRET_ACCESS_KEY!,
  },
  // The SDK defaults to WHEN_SUPPORTED, which signs `x-amz-checksum-crc32` into
  // every presigned PUT. Presigning has no body, so the value is the CRC32 of
  // zero bytes (`AAAAAA==`) and S3 refuses the browser's real body with a 400.
  // Measured with scripts/tmp-s3-cors-preflight.ts.
  requestChecksumCalculation: "WHEN_REQUIRED",
})

export function buildKey(userId: string, lectureId: string, filename: string): string {
  if (!userId || !lectureId || !filename) {
    throw new StorageError("Invalid key parameters", "INVALID_INPUT")
  }
  if (filename.includes("/") || filename.includes("\\")) {
    throw new StorageError("Filename cannot contain path separators", "INVALID_INPUT")
  }
  const prefix = env.AWS_S3_PREFIX
  return `${prefix}/users/${userId}/lectures/${lectureId}/${filename}`
}

export async function uploadBuffer(
  key: string,
  buffer: Buffer | Uint8Array,
  contentType: string,
): Promise<string> {
  try {
    await s3Client.send(
      new PutObjectCommand({
        Bucket: env.AWS_S3_BUCKET!,
        Key: key,
        Body: buffer,
        ContentType: contentType,
      }),
    )
    return `s3://${env.AWS_S3_BUCKET}/${key}`
  } catch (error) {
    if (error instanceof S3ServiceException) {
      throw new StorageError(
        `S3 upload failed: ${error.message}`,
        "STORAGE_UPLOAD_FAILED",
        error.$metadata.httpStatusCode,
      )
    }
    throw error
  }
}

/**
 * A short-lived URL the browser may PUT one file to.
 *
 * **`contentLength` is part of the signature, and that is the point.** The caller
 * validates a declared size against a maximum, and before this the number was then
 * thrown away: the signed URL constrained only the content type, so a client that
 * declared one byte could upload fifty gigabytes to the bucket and the project paid for
 * it. S3 now rejects any body that is not exactly this long, so the limit is enforced by
 * the store rather than trusted from the client.
 *
 * Both headers are named in `signableHeaders` deliberately. The presigner force-adds
 * `content-type` to its *unsignable* set, and `getCanonicalHeaders` in
 * `@smithy/signature-v4` lets `signableHeaders` override that — so listing them here is
 * what actually gets them signed. `content-length` is not in `ALWAYS_UNSIGNABLE_HEADERS`,
 * so it signs cleanly.
 *
 * The browser sets both headers itself for a `File` body, so callers need no change.
 */
export async function getUploadUrl(
  key: string,
  contentType: string,
  contentLength: number,
  expiresIn = 600,
): Promise<string> {
  return getSignedUrl(
    s3Client,
    new PutObjectCommand({
      Bucket: env.AWS_S3_BUCKET!,
      Key: key,
      ContentType: contentType,
      ContentLength: contentLength,
    }),
    {
      expiresIn,
      signableHeaders: new Set(["content-type", "content-length"]),
    },
  )
}

export async function getFileUrl(key: string, expiresIn = 3600): Promise<string> {
  return getSignedUrl(
    s3Client,
    new GetObjectCommand({
      Bucket: env.AWS_S3_BUCKET!,
      Key: key,
    }),
    { expiresIn },
  )
}

export async function objectExists(key: string): Promise<{
  exists: boolean
  size?: number
  contentType?: string
}> {
  try {
    const response = await s3Client.send(
      new HeadObjectCommand({
        Bucket: env.AWS_S3_BUCKET!,
        Key: key,
      }),
    )
    return {
      exists: true,
      size: response.ContentLength,
      contentType: response.ContentType,
    }
  } catch (error) {
    if (error instanceof S3ServiceException && error.$metadata.httpStatusCode === 404) {
      return { exists: false }
    }
    if (error instanceof S3ServiceException) {
      throw new StorageError(
        `S3 HEAD failed: ${error.message}`,
        "STORAGE_HEAD_FAILED",
        error.$metadata.httpStatusCode,
      )
    }
    throw error
  }
}

export async function downloadBuffer(key: string): Promise<Buffer> {
  try {
    const response = await s3Client.send(
      new GetObjectCommand({
        Bucket: env.AWS_S3_BUCKET!,
        Key: key,
      }),
    )
    const body = await response.Body?.transformToByteArray()
    if (!body) {
      throw new StorageError("Empty response body", "STORAGE_DOWNLOAD_FAILED")
    }
    return Buffer.from(body)
  } catch (error) {
    if (error instanceof S3ServiceException) {
      throw new StorageError(
        `S3 download failed: ${error.message}`,
        "STORAGE_DOWNLOAD_FAILED",
        error.$metadata.httpStatusCode,
      )
    }
    throw error
  }
}

/**
 * Removes an object, and says so when it cannot.
 *
 * Deleting an object must never block the database delete that prompted it: an object that
 * is already gone, or a transient S3 failure, should not leave a user unable to remove
 * their own content. But the failure must not be swallowed either — this bucket has no
 * `s3:ListBucket`, so nothing can ever sweep what gets left behind, and a log line is the
 * only trace an orphan leaves.
 *
 * `context` names what the key was, since the key itself is a hash for audio.
 */
export async function forgetFile(key: string, context: string): Promise<void> {
  try {
    await deleteFile(key)
  } catch (error) {
    console.error(
      `[storage] could not delete ${context} object "${key}":`,
      error instanceof Error ? error.message : error,
    )
  }
}

export async function deleteFile(key: string): Promise<void> {
  try {
    await s3Client.send(
      new DeleteObjectCommand({
        Bucket: env.AWS_S3_BUCKET!,
        Key: key,
      }),
    )
  } catch (error) {
    if (error instanceof S3ServiceException) {
      throw new StorageError(
        `S3 delete failed: ${error.message}`,
        "STORAGE_DELETE_FAILED",
        error.$metadata.httpStatusCode,
      )
    }
    throw error
  }
}
