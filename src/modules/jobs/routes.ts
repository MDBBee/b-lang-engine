import { Router } from "express"
import type { Response } from "express"
import { requireAdmin, requireAuth, type AuthRequest } from "../../core/auth/middleware.js"
import {
  laneSnapshots,
  listAllJobs,
  listJobs,
  watchJobs,
  progressSnapshot,
} from "../../core/jobs/queue.js"
import { cancelOwnJob, deleteJobsAsAdmin } from "./service.js"
import { getJobRetentionDays, setJobRetentionDays } from "./retention.js"
import { queueSettingsView, saveQueueSettings } from "./queue-settings.js"
import {
  deleteJobsBodySchema,
  jobIdSchema,
  jobHistoryQuerySchema,
  queueSettingsBodySchema,
  retentionBodySchema,
} from "./validation.js"

const router = Router()

/**
 * The tray and the history are two different surfaces with two different audiences.
 *
 * Reading and writing are split, not the surface.
 *
 * **Reading** is open to every signed-in user and scoped to them: `GET /`, the stream and
 * `/history` all return that user's own jobs, and only an admin's `/history` widens to
 * everyone's. **Writing** — deleting rows, setting the retention window — is
 * administrative and admin-only, with `requireAdmin` always after `requireAuth`, since it
 * reads the role off the authenticated user.
 *
 * Cancel sits with reading because stopping your own job is not an admin act; it is
 * owner-scoped and answers 404 on a miss, so it never confirms another user's job exists.
 */

// GET /api/jobs - this user's 30 most recent. What the tray reads on load, so it survives
// a reload or a navigation.
router.get("/", requireAuth, async (req: AuthRequest, res: Response) => {
  res.json({ jobs: await listJobs(req.user!.id) })
})

/**
 * GET /api/jobs/history - a longer window than the tray, **scoped by role**.
 *
 * Open to every signed-in user because the tray alone is not a record: the only job an
 * ordinary user can currently cause is audio warming, which is deliberately silent and
 * clears itself the moment it finishes — so without this they have nowhere to see their
 * own work at all. An admin gets every user's jobs and the owner's email; everybody else
 * gets their own, in the tray's shape, with no owner fields and so no other address.
 *
 * Writing is a different question and stays admin-only: see the delete and retention
 * routes below.
 */
router.get("/history", requireAuth, async (req: AuthRequest, res: Response) => {
  const { limit } = jobHistoryQuerySchema.parse(req.query)
  const admin = req.user!.role === "admin"
  res.json({
    jobs: admin ? await listAllJobs(limit) : await listJobs(req.user!.id, limit),
    // Said plainly rather than inferred from the rows, so the client never has to guess
    // whether an empty list means "nothing ran" or "not allowed to see the rest".
    scope: admin ? "all" : "own",
  })
})

// DELETE /api/jobs - remove finished jobs, whosever they are. Live jobs are reported back
// as skipped rather than deleted; see the service for why.
router.delete("/", requireAuth, requireAdmin, async (req: AuthRequest, res: Response) => {
  const { ids } = deleteJobsBodySchema.parse(req.body)
  res.json(await deleteJobsAsAdmin(ids))
})

// GET /api/jobs/retention - how many days finished jobs are kept.
router.get("/retention", requireAuth, requireAdmin, async (_req: AuthRequest, res: Response) => {
  res.json({ days: await getJobRetentionDays() })
})

// PATCH /api/jobs/retention - change it, and sweep straight away so the number means
// something on the list the admin is looking at.
router.patch("/retention", requireAuth, requireAdmin, async (req: AuthRequest, res: Response) => {
  const { days } = retentionBodySchema.parse(req.body)
  res.json(await setJobRetentionDays(days))
})

// GET /api/jobs/lanes - how busy each lane is right now.
//
// Admin-only because it reports the whole instance rather than the caller's own work, and
// deliberately not part of the SSE stream: it is read when the panel is opened, so an
// idle app sends nothing. Costs no query — `laneSnapshots` reads the live queue objects.
router.get("/lanes", requireAuth, requireAdmin, (_req: AuthRequest, res: Response) => {
  res.json({ lanes: laneSnapshots() })
})

// GET /api/jobs/queue-settings - the saved queue tuning, what is in force, and each
// lane's current depth. One request because an admin opening this asks both questions at
// once: what is it set to, and is it holding anything up.
router.get("/queue-settings", requireAuth, requireAdmin, async (_req, res: Response) => {
  res.json(await queueSettingsView())
})

// PATCH /api/jobs/queue-settings - change one or more. The lane limits take effect as
// they are saved; the two restart-only values are reported back as such by the GET shape
// above, which is where the UI gets its notice from.
router.patch("/queue-settings", requireAuth, requireAdmin, async (req, res: Response) => {
  res.json(await saveQueueSettings(queueSettingsBodySchema.parse(req.body)))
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

  /**
   * Cleanup is registered **before the first await**, and is idempotent.
   *
   * It used to be attached after the opening `sendList()`, which is a database round
   * trip: a client that disconnected during it had already fired `close` by the time the
   * listener existed, so the handler never ran and the heartbeat interval and the watcher
   * leaked for the life of the process — each leaked watcher going on to query the
   * database on every status change, for a response nobody reads.
   */
  let unwatch: (() => void) | null = null
  let heartbeat: NodeJS.Timeout | null = null

  function cleanup() {
    open = false
    if (heartbeat) clearInterval(heartbeat)
    if (unwatch) unwatch()
    heartbeat = null
    unwatch = null
  }

  res.on("close", cleanup)

  // A comment frame, not an event: it stops a proxy closing an idle stream and touches
  // neither the database nor the client's handlers.
  heartbeat = setInterval(() => {
    if (open && !res.writableEnded) res.write(": keep-alive\n\n")
  }, 25_000)

  // Guarded: this is a query, and an unhandled rejection from it would exit the process.
  await sendList().catch((error: unknown) => {
    console.error("[jobs] could not send the opening job list:", error)
  })

  // Closed while that first list was in flight. Without this the watcher below would be
  // registered onto a dead response, and nothing would ever remove it again.
  if (!open || res.writableEnded) {
    cleanup()
    return
  }

  unwatch = watchJobs(userId, (change) => {
    if (change === "status") {
      void sendList().catch((error: unknown) => {
        console.error("[jobs] could not push a job list update:", error)
      })
    } else {
      send("progress", progressSnapshot(known))
    }
  })
})

// POST /api/jobs/:id/cancel - stop a running job, so the model call ends rather than
// finishing work nobody is waiting for.
router.post("/:id/cancel", requireAuth, async (req: AuthRequest, res: Response) => {
  const { id } = jobIdSchema.parse(req.params)
  res.json(await cancelOwnJob(req.user!.id, id))
})

export default router
