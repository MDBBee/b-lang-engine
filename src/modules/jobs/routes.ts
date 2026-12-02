import { Router } from "express"
import type { NextFunction, Response } from "express"
import { requireAdmin, requireAuth, type AuthRequest } from "../../core/auth/middleware.js"
import { listAllJobs, listJobs, watchJobs, progressSnapshot } from "../../core/jobs/queue.js"
import { cancelOwnJob, deleteJobsAsAdmin } from "./service.js"
import { getJobRetentionDays, setJobRetentionDays } from "./retention.js"
import {
  deleteJobsBodySchema,
  jobIdSchema,
  jobHistoryQuerySchema,
  retentionBodySchema,
} from "./validation.js"

const router = Router()

/**
 * The tray and the history are two different surfaces with two different audiences.
 *
 * Every signed-in user has a tray: it reports the work their own actions started, so
 * `GET /` and the stream stay on `requireAuth` and show that user's jobs alone. Browsing
 * and pruning the history is an administrative job and is admin-only — `requireAdmin`
 * always after `requireAuth`, since it reads the role off the authenticated user — and it
 * covers **every** user's jobs, which is the point of an admin having it.
 */

// GET /api/jobs - this user's 30 most recent. What the tray reads on load, so it survives
// a reload or a navigation.
router.get("/", requireAuth, async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    res.json({ jobs: await listJobs(req.user!.id) })
  } catch (error) {
    next(error)
  }
})

// GET /api/jobs/history - every user's jobs over a longer window, for the admin dialog in
// Settings. Carries the owner's email so a row can be read back to a person.
router.get(
  "/history",
  requireAuth,
  requireAdmin,
  async (req: AuthRequest, res: Response, next: NextFunction) => {
    try {
      const { limit } = jobHistoryQuerySchema.parse(req.query)
      res.json({ jobs: await listAllJobs(limit) })
    } catch (error) {
      next(error)
    }
  },
)

// DELETE /api/jobs - remove finished jobs, whosever they are. Live jobs are reported back
// as skipped rather than deleted; see the service for why.
router.delete(
  "/",
  requireAuth,
  requireAdmin,
  async (req: AuthRequest, res: Response, next: NextFunction) => {
    try {
      const { ids } = deleteJobsBodySchema.parse(req.body)
      res.json(await deleteJobsAsAdmin(ids))
    } catch (error) {
      next(error)
    }
  },
)

// GET /api/jobs/retention - how many days finished jobs are kept.
router.get(
  "/retention",
  requireAuth,
  requireAdmin,
  async (_req: AuthRequest, res: Response, next: NextFunction) => {
    try {
      res.json({ days: await getJobRetentionDays() })
    } catch (error) {
      next(error)
    }
  },
)

// PATCH /api/jobs/retention - change it, and sweep straight away so the number means
// something on the list the admin is looking at.
router.patch(
  "/retention",
  requireAuth,
  requireAdmin,
  async (req: AuthRequest, res: Response, next: NextFunction) => {
    try {
      const { days } = retentionBodySchema.parse(req.body)
      res.json(await setJobRetentionDays(days))
    } catch (error) {
      next(error)
    }
  },
)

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
