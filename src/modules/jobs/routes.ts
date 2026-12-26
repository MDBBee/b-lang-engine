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

router.get("/", requireAuth, async (req: AuthRequest, res: Response) => {
  res.json({ jobs: await listJobs(req.user!.id) })
})

router.get("/history", requireAuth, async (req: AuthRequest, res: Response) => {
  const { limit } = jobHistoryQuerySchema.parse(req.query)
  const admin = req.user!.role === "admin"
  res.json({
    jobs: admin ? await listAllJobs(limit) : await listJobs(req.user!.id, limit),
    scope: admin ? "all" : "own",
  })
})

router.delete("/", requireAuth, requireAdmin, async (req: AuthRequest, res: Response) => {
  const { ids } = deleteJobsBodySchema.parse(req.body)
  res.json(await deleteJobsAsAdmin(ids))
})

router.get("/retention", requireAuth, requireAdmin, async (_req: AuthRequest, res: Response) => {
  res.json({ days: await getJobRetentionDays() })
})

router.patch("/retention", requireAuth, requireAdmin, async (req: AuthRequest, res: Response) => {
  const { days } = retentionBodySchema.parse(req.body)
  res.json(await setJobRetentionDays(days))
})

router.get("/lanes", requireAuth, requireAdmin, (_req: AuthRequest, res: Response) => {
  res.json({ lanes: laneSnapshots() })
})

router.get("/queue-settings", requireAuth, requireAdmin, async (_req, res: Response) => {
  res.json(await queueSettingsView())
})

router.patch("/queue-settings", requireAuth, requireAdmin, async (req, res: Response) => {
  res.json(await saveQueueSettings(queueSettingsBodySchema.parse(req.body)))
})

router.get("/stream", requireAuth, async (req: AuthRequest, res: Response) => {
  const userId = req.user!.id

  res.setHeader("Content-Type", "text/event-stream; charset=utf-8")
  res.setHeader("Cache-Control", "no-cache, no-transform")
  res.setHeader("Connection", "keep-alive")
  res.setHeader("X-Accel-Buffering", "no")
  res.flushHeaders()

  let open = true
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

  heartbeat = setInterval(() => {
    if (open && !res.writableEnded) res.write(": keep-alive\n\n")
  }, 25_000)

  await sendList().catch((error: unknown) => {
    console.error("[jobs] could not send the opening job list:", error)
  })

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

router.post("/:id/cancel", requireAuth, async (req: AuthRequest, res: Response) => {
  const { id } = jobIdSchema.parse(req.params)
  res.json(await cancelOwnJob(req.user!.id, id))
})

export default router
