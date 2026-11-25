/** Public counts for all users; admin-only management of shared content below. */
import { Router, type NextFunction, type Response } from "express"
import { z } from "zod"
import { requireAdmin, requireAuth, type AuthRequest } from "../../core/auth/middleware.js"
import * as service from "./service.js"

const router = Router()

/** Counts are available to every signed-in user, unlike the management list below. */
router.get("/counts", requireAuth, async (_req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    res.json(await service.countSharedContent())
  } catch (err) {
    next(err)
  }
})

router.use(requireAuth, requireAdmin)

const idSchema = z.string().uuid()

router.get("/", async (_req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    res.json({ entries: await service.listSharedContent() })
  } catch (err) {
    next(err)
  }
})

router.delete("/lectures/:id", async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const deleted = await service.deleteSharedLecture(idSchema.parse(req.params.id))
    if (!deleted) {
      res.status(404).json({ error: "Shared lecture not found.", code: "NOT_FOUND" })
      return
    }
    res.status(204).end()
  } catch (err) {
    next(err)
  }
})

router.delete("/tests/:id", async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const deleted = await service.deleteSharedTest(idSchema.parse(req.params.id))
    if (!deleted) {
      res.status(404).json({ error: "Shared test not found.", code: "NOT_FOUND" })
      return
    }
    res.status(204).end()
  } catch (err) {
    next(err)
  }
})

export default router
