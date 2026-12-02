import { Router } from "express"
import type { NextFunction, Response } from "express"
import { z } from "zod"
import { requireAuth, type AuthRequest } from "../../core/auth/middleware.js"
import { listJobs, watchJobs, progressSnapshot } from "../../core/jobs/queue.js"
import { cancelOwnJob } from "./service.js"

const router = Router()

const jobIdSchema = z.object({ id: z.string().uuid("A job id must be a uuid") })

// GET /api/jobs - this user's recent jobs. What the tray reads on load, so it survives
// a reload or a navigation.
router.get("/", requireAuth, async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    res.json({ jobs: await listJobs(req.user!.id) })
  } catch (error) {
    next(error)
  }
})

/**
 * GET /api/jobs/stream - live job updates for this user, on any page.
 *
 * Two event kinds, for one reason: `jobs` carries the whole list and costs a query, while
 * `progress` carries only the moving numbers and costs nothing, because live progress is
 * held in memory. A generation that ticks twenty times therefore sends twenty cheap
 * frames and no extra queries.
 */
router.get("/stream", requireAuth, async (req: AuthRequest, res: Response) => {
  const userId = req.user!.id

  res.setHeader("Content-Type", "text/event-stream; charset=utf-8")
  res.setHeader("Cache-Control", "no-cache, no-transform")
  res.setHeader("Connection", "keep-alive")
  res.setHeader("X-Accel-Buffering", "no")
  res.flushHeaders()

  let open = true
  /** Ids from the last list sent, so a progress frame knows which jobs to report on. */
  let known: string[] = []

  function send(event: string, data: unknown) {
    if (!open || res.writableEnded) return
    res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`)
  }

  async function sendList() {
    const list = await listJobs(userId)
    known = list.map((job) => job.id)
    send("jobs", list)
  }

  await sendList()

  const unwatch = watchJobs(userId, (change) => {
    if (change === "status") void sendList()
    else send("progress", progressSnapshot(known))
  })

  // A comment frame, not an event: it stops a proxy closing an idle stream and touches
  // neither the database nor the client's handlers.
  const heartbeat = setInterval(() => {
    if (open && !res.writableEnded) res.write(": keep-alive\n\n")
  }, 25_000)

  res.on("close", () => {
    open = false
    clearInterval(heartbeat)
    unwatch()
  })
})

// POST /api/jobs/:id/cancel - stop a running job, so the model call ends rather than
// finishing work nobody is waiting for.
router.post("/:id/cancel", requireAuth, async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const { id } = jobIdSchema.parse(req.params)
    res.json(await cancelOwnJob(req.user!.id, id))
  } catch (error) {
    next(error)
  }
})

export default router
