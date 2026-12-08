import { Router, type Response } from "express"
import { z } from "zod"
import { requireAdmin, requireAuth, type AuthRequest } from "../../core/auth/middleware.js"
import { blockUserSchema, updateUserSchema } from "./validation.js"
import * as service from "./service.js"
import { getUserTests } from "../tests/sessions.service.js"

const router = Router()

/** Every route is admin-only. */
router.use(requireAuth, requireAdmin)

const listQuerySchema = z.object({ q: z.string().trim().max(200).optional() })

router.get("/", async (req: AuthRequest, res: Response) => {
  const { q } = listQuerySchema.parse(req.query)
  res.json({ users: await service.listUsers(q) })
})

const idSchema = z.string().min(1)

/** The test sessions one user has started, for an admin looking into their progress. */
router.get("/:id/tests", async (req: AuthRequest, res: Response) => {
  const id = idSchema.parse(req.params.id)
  const target = await service.findUser(id)
  if (!target) return res.status(404).json({ error: "User not found.", code: "NOT_FOUND" })
  res.json({ user: target, tests: await getUserTests(id) })
})

router.get("/:id/activity", async (req: AuthRequest, res: Response) => {
  const id = idSchema.parse(req.params.id)
  const user = await service.findUser(id)
  if (!user) return res.status(404).json({ error: "User not found.", code: "NOT_FOUND" })
  res.json({ user, activity: await service.getUserActivity(id) })
})

router.patch("/:id", async (req: AuthRequest, res: Response) => {
  const id = idSchema.parse(req.params.id)
  const input = updateUserSchema.parse(req.body)
  res.json({ user: await service.updateUser(req.user!.id, id, input) })
})

/**
 * Block an account. The duration is a word (`1h`…`unlimited`); the engine works out when
 * it lifts, and signs the person out by deleting their sessions.
 */
router.post("/:id/block", async (req: AuthRequest, res: Response) => {
  const id = idSchema.parse(req.params.id)
  const input = blockUserSchema.parse(req.body)
  res.json({ user: await service.blockUser(req.user!.id, id, input) })
})

router.delete("/:id/block", async (req: AuthRequest, res: Response) => {
  const id = idSchema.parse(req.params.id)
  res.json({ user: await service.unblockUser(id) })
})

router.delete("/:id", async (req: AuthRequest, res: Response) => {
  await service.deleteUser(req.user!.id, idSchema.parse(req.params.id))
  res.status(204).end()
})

export default router
