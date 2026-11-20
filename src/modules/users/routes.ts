import { Router, type NextFunction, type Response } from "express"
import { z } from "zod"
import { requireAdmin, requireAuth, type AuthRequest } from "../../core/auth/middleware.js"
import { updateUserSchema } from "./validation.js"
import * as service from "./service.js"

const router = Router()

/** Every route is admin-only. */
router.use(requireAuth, requireAdmin)

router.get("/", async (_req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    res.json({ users: await service.listUsers() })
  } catch (err) {
    next(err)
  }
})

const idSchema = z.string().min(1)

router.get("/:id/activity", async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const id = idSchema.parse(req.params.id)
    const user = await service.findUser(id)
    if (!user) return res.status(404).json({ error: "User not found.", code: "NOT_FOUND" })
    res.json({ user, activity: await service.getUserActivity(id) })
  } catch (err) {
    respond(err, res, next)
  }
})

router.patch("/:id", async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const id = idSchema.parse(req.params.id)
    const input = updateUserSchema.parse(req.body)
    res.json({ user: await service.updateUser(req.user!.id, id, input) })
  } catch (err) {
    respond(err, res, next)
  }
})

router.delete("/:id", async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    await service.deleteUser(req.user!.id, idSchema.parse(req.params.id))
    res.status(204).end()
  } catch (err) {
    respond(err, res, next)
  }
})

function respond(err: unknown, res: Response, next: NextFunction) {
  if (err instanceof z.ZodError) {
    res.status(400).json({ error: err.issues[0].message, code: "INVALID_INPUT" })
    return
  }
  if (err instanceof service.UserAdminError) {
    res.status(err.status).json({ error: err.message, code: err.code })
    return
  }
  next(err)
}

export default router
