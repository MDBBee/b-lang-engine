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
import {
  createVocabulary,
  getUserVocabulary,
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

router.put("/collections/:id", (_req, res) => res.status(410).json({ error: "Removed", code: "GONE" }))

router.delete("/collections/:id", (_req, res) => res.status(410).json({ error: "Removed", code: "GONE" }))

router.get("/due", (_req, res) => res.status(410).json({ error: "Removed", code: "GONE" }))

// GET /api/vocabulary - Get all user vocabulary with filters
router.get("/", requireAuth, async (req: AuthRequest, res: Response) => {
  const userId = req.user!.id
  const filters = listVocabularyQuerySchema.parse(req.query)
  const entries = await getUserVocabulary(userId, filters)
  res.json({ vocabulary: entries, total: entries.length })
})

// POST /api/vocabulary - Create new vocabulary entry
router.post("/", requireAuth, async (req: AuthRequest, res: Response) => {
  const userId = req.user!.id
  const input = createVocabularySchema.parse(req.body)
  const entry = await createVocabulary(userId, input.word, input.context, input.translation, input.collectionId)
  res.status(201).json({ vocabulary: entry })
})

// PUT /api/vocabulary/:id - Update vocabulary entry
router.put("/:id", requireAuth, async (req: AuthRequest, res: Response) => {
  const id = req.params.id as string
  const userId = req.user!.id
  const input = updateVocabularySchema.parse(req.body)
  const entry = await updateVocabulary(id, userId, input)
  res.json({ vocabulary: entry })
})

// DELETE /api/vocabulary/:id - Delete vocabulary entry
router.delete("/:id", requireAuth, async (req: AuthRequest, res: Response) => {
  const id = req.params.id as string
  const userId = req.user!.id
  await deleteVocabulary(id, userId)
  res.status(200).json({ success: true })
})

// POST /api/vocabulary/:id/breakdown - Generate a deep/shallow grammar breakdown
router.post("/:id/breakdown", requireAuth, rateLimitModelCalls(), async (req: AuthRequest, res: Response) => {
  const id = req.params.id as string
  const userId = req.user!.id
  const { depth } = generateBreakdownSchema.parse(req.body)
  const entry = await saveVocabularyBreakdown(id, userId, depth)
  res.json({ vocabulary: entry })
})

// POST /api/vocabulary/review - Review a vocabulary word (SM-2)
router.post("/review", requireAuth, async (req: AuthRequest, res: Response) => {
  const userId = req.user!.id
  const input = reviewVocabularySchema.parse(req.body)
  const entry = await reviewVocabulary(input.vocabularyId, userId, input.quality)
  await addXP(userId, 5)
  await recordActivity(userId)
  res.json({ vocabulary: entry, xpEarned: 5 })
})

export default router
