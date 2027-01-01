import type { Response } from "express"

const KEEP_ALIVE_MS = 25_000

export function keepAlive(res: Response): void {
  const timer = setInterval(() => {
    if (!res.writableEnded) res.write(": keep-alive\n\n")
  }, KEEP_ALIVE_MS)
  res.on("close", () => clearInterval(timer))
}
