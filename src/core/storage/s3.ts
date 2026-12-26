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
