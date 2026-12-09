/**
 * Checks both reasons a browser upload to S3 can fail, without uploading anything.
 *
 *  1. Does the bucket answer a CORS preflight for the direct PUT that
 *     `lectures/:id/files/sign` hands the browser?
 *  2. Does the presigned URL carry a checksum of an empty body?
 *
 * OPTIONS only - no object is ever created.
 */
import { request } from "node:https"
import { getUploadUrl } from "../src/core/storage/s3.js"
import { env } from "../src/core/config.js"

const ORIGINS = [
  "http://localhost:3000",
  "http://localhost:3002",
  ...(env.FRONTEND_URL ? env.FRONTEND_URL.split(",").map((o) => o.trim()) : []),
]

function preflight(url: string, origin: string) {
  const target = new URL(url)
  return new Promise<void>((resolve) => {
    const req = request(
      {
        host: target.host,
        path: target.pathname + target.search,
        method: "OPTIONS",
        headers: {
          Origin: origin,
          "Access-Control-Request-Method": "PUT",
          "Access-Control-Request-Headers": "content-type",
        },
      },
      (res) => {
        let body = ""
        res.on("data", (c) => (body += c))
        res.on("end", () => {
          const allow = Object.entries(res.headers)
            .filter(([k]) => k.toLowerCase().startsWith("access-control-"))
            .map(([k, v]) => `    ${k}: ${v}`)
            .join("\n")
          console.log(`\n[${origin}]  status ${res.statusCode}`)
          console.log(allow || "    (no access-control-* headers)")
          const code = body.match(/<Code>([^<]+)<\/Code>/)?.[1]
          const msg = body.match(/<Message>([^<]+)<\/Message>/)?.[1]
          if (code || msg) console.log(`    body: ${code ?? ""} ${msg ?? ""}`)
          resolve()
        })
      },
    )
    req.on("error", (e) => {
      console.log(`\n[${origin}]  connection failed: ${(e as Error).message}`)
      resolve()
    })
    req.end()
  })
}

const url = await getUploadUrl(
  `${env.AWS_S3_PREFIX}/cors-probe/never-written.png`,
  "image/png",
  1234,
)
const q = new URL(url).searchParams
console.log(`signed headers  : ${q.get("X-Amz-SignedHeaders")}`)

const checksum = [...q.keys()].filter((k) => k.includes("checksum"))
console.log(`checksum params : ${checksum.length ? checksum.join(", ") : "(none - good)"}`)
if (checksum.length) {
  const empty = q.get("x-amz-checksum-crc32") === "AAAAAA=="
  console.log(
    `  ^ the URL commits to CRC32 ${q.get("x-amz-checksum-crc32")}` +
      (empty ? " - the checksum of an EMPTY body." : ".") +
      "\n    A real browser PUT is then refused 400 even once CORS allows it." +
      '\n    Fix: requestChecksumCalculation: "WHEN_REQUIRED" on the S3Client.',
  )
}

for (const origin of ORIGINS) await preflight(url, origin)
