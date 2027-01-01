import { Router } from "express"
import type { Response } from "express"
import { requireAuth, type AuthRequest } from "../../core/auth/middleware.js"
import { rateLimitModelCalls } from "../../core/http/rate-limit.js"
import {
  createVocabularySchema,
  updateVocabularySchema,
  listVocabularyQuerySchema,
  reviewVocabularySchema,
  createVocabularyCollectionSchema,
  generateBreakdownSchema,
} from "./validation.js"
import { enqueueJob } from "../../core/jobs/queue.js"
import {
  createVocabulary,
  getUserVocabulary,
  getVocabulary,
  mayOverwriteBreakdown,
  updateVocabulary,
  deleteVocabulary,
  reviewVocabulary,
  saveVocabularyBreakdown,
  getUserVocabularyCollections,
  createVocabularyCollection,
} from "./service.js"
import { addXP, recordActivity } from "../progress/service.js"

const router = Router()

router.get("/collections", requireAuth, async (req: AuthRequest, res: Response) => {
  const collections = await getUserVocabularyCollections(req.user!.id)
  res.json({ collections })
})

router.post("/collections", requireAuth, async (req: AuthRequest, res: Response) => {
  const input = createVocabularyCollectionSchema.parse(req.body)
  const collection = await createVocabularyCollection(req.user!.id, input.name)
  res.status(201).json({ collection })
})

router.get("/", requireAuth, async (req: AuthRequest, res: Response) => {
  const userId = req.user!.id
  const filters = listVocabularyQuerySchema.parse(req.query)
  const entries = await getUserVocabulary(userId, filters)
  res.json({ vocabulary: entries, total: entries.length })
})

router.post("/", requireAuth, async (req: AuthRequest, res: Response) => {
  const userId = req.user!.id
  const input = createVocabularySchema.parse(req.body)
  const { entry, created } = await createVocabulary(
    userId,
    input.word,
    input.context,
    input.collectionId,
  )
  res.status(created ? 201 : 200).json({ vocabulary: entry, created })
})

router.get("/:id", requireAuth, async (req: AuthRequest, res: Response) => {
  const entry = await getVocabulary(req.params.id as string, req.user!.id)
  res.json({ vocabulary: entry })
})

router.put("/:id", requireAuth, async (req: AuthRequest, res: Response) => {
  const id = req.params.id as string
  const userId = req.user!.id
  const input = updateVocabularySchema.parse(req.body)
  const entry = await updateVocabulary(id, userId, input)
  res.json({ vocabulary: entry })
})

router.delete("/:id", requireAuth, async (req: AuthRequest, res: Response) => {
  const id = req.params.id as string
  const userId = req.user!.id
  await deleteVocabulary(id, userId)
  res.status(200).json({ success: true })
})

router.post(
  "/:id/breakdown",
  requireAuth,
  rateLimitModelCalls(),
  async (req: AuthRequest, res: Response) => {
    const id = req.params.id as string
    const userId = req.user!.id
    const { depth, force: wanted } = generateBreakdownSchema.parse(req.body)
    const force = await mayOverwriteBreakdown(id, userId, depth, wanted, req.user!.role)
    const entry = await saveVocabularyBreakdown(id, userId, depth, force)
    res.json({ vocabulary: entry })
  },
)

router.post(
  "/:id/breakdown/queue",
  requireAuth,
  rateLimitModelCalls(),
  async (req: AuthRequest, res: Response) => {
    const id = req.params.id as string
    const userId = req.user!.id
    const { depth, force: wanted } = generateBreakdownSchema.parse(req.body)
    const force = await mayOverwriteBreakdown(id, userId, depth, wanted, req.user!.role)
    const entry = await getVocabulary(id, userId)

    const job = await enqueueJob(
      { userId, type: "vocabulary-breakdown", label: `Breakdown: ${entry.word}` },
      async ({ signal }) => {
        await saveVocabularyBreakdown(id, userId, depth, force, signal)
        return { vocabularyId: id }
      },
    )

    res.status(202).json({ jobId: job.id })
  },
)

router.post("/review", requireAuth, async (req: AuthRequest, res: Response) => {
  const userId = req.user!.id
  const input = reviewVocabularySchema.parse(req.body)
  const entry = await reviewVocabulary(input.vocabularyId, userId, input.quality)
  await addXP(userId, 5)
  await recordActivity(userId)
  res.json({ vocabulary: entry, xpEarned: 5 })
})

export default router
