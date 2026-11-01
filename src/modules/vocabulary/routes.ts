import { Router } from "express"
import type { Response } from "express"
import { requireAuth, type AuthRequest } from "../../core/auth/middleware.js"
import {
  createVocabularySchema,
  updateVocabularySchema,
  listVocabularyQuerySchema,
  reviewVocabularySchema,
  createVocabularyCollectionSchema,
  updateVocabularyCollectionSchema,
} from "./validation.js"
import {
  createVocabulary,
  getUserVocabulary,
  getVocabulary,
  updateVocabulary,
  deleteVocabulary,
  getDueWords,
  reviewVocabulary,
  getUserVocabularyCollections,
  createVocabularyCollection,
  updateVocabularyCollection,
  deleteVocabularyCollection,
  VocabularyError,
} from "./service.js"
import { addXP, recordActivity } from "../progress/service.js"

const router = Router()

router.get("/collections", requireAuth, async (req: AuthRequest, res: Response) => {
  try {
    const collections = await getUserVocabularyCollections(req.user!.id)
    res.json({ collections })
  } catch (error) {
    console.error("Get vocabulary collections error:", error)
    res.status(500).json({ error: "Could not load vocabulary folders.", code: "INTERNAL_ERROR" })
  }
})

router.post("/collections", requireAuth, async (req: AuthRequest, res: Response) => {
  try {
    const input = createVocabularyCollectionSchema.parse(req.body)
    const collection = await createVocabularyCollection(req.user!.id, input.name)
    res.status(201).json({ collection })
  } catch (error) {
    if (error instanceof VocabularyError) {
      res.status(error.status).json({ error: error.message, code: error.code })
    } else if (error instanceof Error && error.name === "ZodError") {
      const zodError = error as any
      res.status(400).json({ error: zodError.errors?.[0]?.message || "Validation failed", code: "VALIDATION_ERROR" })
    } else {
      console.error("Create vocabulary collection error:", error)
      res.status(500).json({ error: "Could not create this folder.", code: "INTERNAL_ERROR" })
    }
  }
})

router.put("/collections/:id", requireAuth, async (req: AuthRequest, res: Response) => {
  try {
    const input = updateVocabularyCollectionSchema.parse(req.body)
    const collection = await updateVocabularyCollection(req.params.id as string, req.user!.id, input.name)
    res.json({ collection })
  } catch (error) {
    if (error instanceof VocabularyError) {
      res.status(error.status).json({ error: error.message, code: error.code })
    } else if (error instanceof Error && error.name === "ZodError") {
      const zodError = error as any
      res.status(400).json({ error: zodError.errors?.[0]?.message || "Validation failed", code: "VALIDATION_ERROR" })
    } else {
      console.error("Rename vocabulary collection error:", error)
      res.status(500).json({ error: "Could not rename this folder.", code: "INTERNAL_ERROR" })
    }
  }
})

router.delete("/collections/:id", requireAuth, async (req: AuthRequest, res: Response) => {
  try {
    await deleteVocabularyCollection(req.params.id as string, req.user!.id)
    res.json({ success: true })
  } catch (error) {
    if (error instanceof VocabularyError) {
      res.status(error.status).json({ error: error.message, code: error.code })
    } else {
      console.error("Delete vocabulary collection error:", error)
      res.status(500).json({ error: "Could not delete this folder.", code: "INTERNAL_ERROR" })
    }
  }
})

// GET /api/vocabulary/due - Get vocabulary due for review
router.get("/due", requireAuth, async (req: AuthRequest, res: Response) => {
  try {
    const userId = req.user!.id
    const entries = await getDueWords(userId)
    res.json({ vocabulary: entries })
  } catch (error) {
    console.error("Get due vocabulary error:", error)
    res.status(500).json({
      error: "Internal server error",
      code: "INTERNAL_ERROR",
    })
  }
})

// GET /api/vocabulary - Get all user vocabulary with filters
router.get("/", requireAuth, async (req: AuthRequest, res: Response) => {
  try {
    const userId = req.user!.id
    const filters = listVocabularyQuerySchema.parse(req.query)
    const entries = await getUserVocabulary(userId, filters)
    res.json({ vocabulary: entries, total: entries.length })
  } catch (error) {
    if (error instanceof Error && error.name === "ZodError") {
      const zodError = error as any
      res.status(400).json({
        error: zodError.errors?.[0]?.message || "Validation failed",
        code: "VALIDATION_ERROR",
      })
    } else {
      console.error("Get vocabulary error:", error)
      res.status(500).json({
        error: "Internal server error",
        code: "INTERNAL_ERROR",
      })
    }
  }
})

// POST /api/vocabulary - Create new vocabulary entry
router.post("/", requireAuth, async (req: AuthRequest, res: Response) => {
  try {
    const userId = req.user!.id
    const input = createVocabularySchema.parse(req.body)
    const entry = await createVocabulary(userId, input.word, input.context, input.translation, input.collectionId)
    res.status(201).json({ vocabulary: entry })
  } catch (error) {
    if (error instanceof Error && error.name === "ZodError") {
      const zodError = error as any
      res.status(400).json({
        error: zodError.errors?.[0]?.message || "Validation failed",
        code: "VALIDATION_ERROR",
      })
    } else {
      console.error("Create vocabulary error:", error)
      res.status(500).json({
        error: "Internal server error",
        code: "INTERNAL_ERROR",
      })
    }
  }
})

// GET /api/vocabulary/:id - Get single vocabulary entry
router.get("/:id", requireAuth, async (req: AuthRequest, res: Response) => {
  try {
    const id = req.params.id as string
    const userId = req.user!.id
    const entry = await getVocabulary(id, userId)
    res.json({ vocabulary: entry })
  } catch (error) {
    if (error instanceof VocabularyError) {
      res.status(error.status).json({
        error: error.message,
        code: error.code,
      })
    } else {
      console.error("Get vocabulary entry error:", error)
      res.status(500).json({
        error: "Internal server error",
        code: "INTERNAL_ERROR",
      })
    }
  }
})

// PUT /api/vocabulary/:id - Update vocabulary entry
router.put("/:id", requireAuth, async (req: AuthRequest, res: Response) => {
  try {
    const id = req.params.id as string
    const userId = req.user!.id
    const input = updateVocabularySchema.parse(req.body)
    const entry = await updateVocabulary(id, userId, input)
    res.json({ vocabulary: entry })
  } catch (error) {
    if (error instanceof VocabularyError) {
      res.status(error.status).json({
        error: error.message,
        code: error.code,
      })
    } else if (error instanceof Error && error.name === "ZodError") {
      const zodError = error as any
      res.status(400).json({
        error: zodError.errors?.[0]?.message || "Validation failed",
        code: "VALIDATION_ERROR",
      })
    } else {
      console.error("Update vocabulary error:", error)
      res.status(500).json({
        error: "Internal server error",
        code: "INTERNAL_ERROR",
      })
    }
  }
})

// DELETE /api/vocabulary/:id - Delete vocabulary entry
router.delete("/:id", requireAuth, async (req: AuthRequest, res: Response) => {
  try {
    const id = req.params.id as string
    const userId = req.user!.id
    await deleteVocabulary(id, userId)
    res.status(200).json({ success: true })
  } catch (error) {
    if (error instanceof VocabularyError) {
      res.status(error.status).json({
        error: error.message,
        code: error.code,
      })
    } else {
      console.error("Delete vocabulary error:", error)
      res.status(500).json({
        error: "Internal server error",
        code: "INTERNAL_ERROR",
      })
    }
  }
})

// POST /api/vocabulary/review - Review a vocabulary word (SM-2)
router.post("/review", requireAuth, async (req: AuthRequest, res: Response) => {
  try {
    const userId = req.user!.id
    const input = reviewVocabularySchema.parse(req.body)
    const entry = await reviewVocabulary(input.vocabularyId, userId, input.quality)
    await addXP(userId, 5)
    await recordActivity(userId)
    res.json({ vocabulary: entry, xpEarned: 5 })
  } catch (error) {
    if (error instanceof VocabularyError) {
      res.status(error.status).json({
        error: error.message,
        code: error.code,
      })
    } else if (error instanceof Error && error.name === "ZodError") {
      const zodError = error as any
      res.status(400).json({
        error: zodError.errors?.[0]?.message || "Validation failed",
        code: "VALIDATION_ERROR",
      })
    } else {
      console.error("Review vocabulary error:", error)
      res.status(500).json({
        error: "Internal server error",
        code: "INTERNAL_ERROR",
      })
    }
  }
})

export default router
