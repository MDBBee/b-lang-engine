import { Router, type Response } from "express"
import { z } from "zod"
import { requireAdmin, requireAuth, type AuthRequest } from "../../core/auth/middleware.js"
import { createLlmModelSchema, updateLlmModelSchema } from "./validation.js"
import * as service from "./service.js"

const router = Router()

/** Every route is admin-only: the catalogue decides what the whole app may call. */
router.use(requireAuth, requireAdmin)

router.get("/", async (_req: AuthRequest, res: Response) => {
  res.json({ models: await service.listModelViews() })
})

router.post("/", async (req: AuthRequest, res: Response) => {
  const input = createLlmModelSchema.parse(req.body)
  res.status(201).json({ model: await service.createModel(input) })
})

/** A model id such as `openai/gpt-4o-mini` has a slash, so rows are keyed by uuid. */
const idSchema = z.uuid()

router.patch("/:id", async (req: AuthRequest, res: Response) => {
  const id = idSchema.parse(req.params.id)
  const input = updateLlmModelSchema.parse(req.body)
  res.json({ model: await service.updateModel(id, input) })
})

router.delete("/:id", async (req: AuthRequest, res: Response) => {
  await service.deleteModel(idSchema.parse(req.params.id))
  res.status(204).end()
})

/** Declare + probe: spends a few tokens per capability. The admin triggers it. */
router.post("/:id/verify", async (req: AuthRequest, res: Response) => {
  const model = await service.verifyModelById(idSchema.parse(req.params.id))
  res.json({ model })
})

router.get("/:id/tts-details", async (req: AuthRequest, res: Response) => {
  res.json(await service.getTtsDetails(idSchema.parse(req.params.id)))
})

export default router
