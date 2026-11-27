import { Router, type NextFunction, type Response } from "express"
import { z } from "zod"
import { requireAdmin, requireAuth, type AuthRequest } from "../../core/auth/middleware.js"
import { createLlmModelSchema, updateLlmModelSchema } from "./validation.js"
import { VerifyError } from "../../core/llm/verify.js"
import * as service from "./service.js"

const router = Router()

/** Every route is admin-only: the catalogue decides what the whole app may call. */
router.use(requireAuth, requireAdmin)

router.get("/", async (_req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    res.json({ models: await service.listModelViews() })
  } catch (err) {
    next(err)
  }
})

router.post("/", async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const input = createLlmModelSchema.parse(req.body)
    res.status(201).json({ model: await service.createModel(input) })
  } catch (err) {
    respond(err, res, next)
  }
})

/** A model id such as `openai/gpt-4o-mini` has a slash, so rows are keyed by uuid. */
const idSchema = z.string().uuid()

router.patch("/:id", async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const id = idSchema.parse(req.params.id)
    const input = updateLlmModelSchema.parse(req.body)
    res.json({ model: await service.updateModel(id, input) })
  } catch (err) {
    respond(err, res, next)
  }
})

router.delete("/:id", async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    await service.deleteModel(idSchema.parse(req.params.id))
    res.status(204).end()
  } catch (err) {
    respond(err, res, next)
  }
})

/** Declare + probe: spends a few tokens per capability. The admin triggers it. */
router.post("/:id/verify", async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const model = await service.verifyModelById(idSchema.parse(req.params.id))
    res.json({ model })
  } catch (err) {
    respond(err, res, next)
  }
})

router.get("/:id/tts-details", async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    res.json(await service.getTtsDetails(idSchema.parse(req.params.id)))
  } catch (err) {
    respond(err, res, next)
  }
})

function respond(err: unknown, res: Response, next: NextFunction) {
  if (err instanceof z.ZodError) {
    res.status(400).json({ error: err.issues[0].message, code: "INVALID_INPUT" })
    return
  }
  if (err instanceof service.LlmModelError || err instanceof VerifyError) {
    res.status(err.status).json({ error: err.message, code: err.code })
    return
  }
  next(err)
}

export default router
