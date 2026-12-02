import { Router } from "express";
import type { Response } from "express";
import { z } from "zod";
import { requireAuth, type AuthRequest } from "../../core/auth/middleware.js";
import { deleteUserHistoryItem, getUserHistory } from "./service.js";

const router = Router();
const deleteHistoryParamsSchema = z.object({
  type: z.enum(["lecture-tests", "taxi-exams"]),
  id: z.string().uuid(),
});
const historyQuerySchema = z.object({
  source: z.enum(["all", "mine", "public", "private"]).default("mine"),
});

router.get("/", requireAuth, async (req: AuthRequest, res: Response) => {
  const query = historyQuerySchema.safeParse(req.query);
  if (!query.success) {
    return res.status(400).json({ error: "Invalid history source.", code: "VALIDATION_ERROR" });
  }

  try {
    const history = await getUserHistory(req.user!.id, query.data.source);
    res.json(history);
  } catch (error) {
    console.error("Get user history failed:", error);
    res.status(500).json({ error: "Could not load history.", code: "INTERNAL_ERROR" });
  }
});

router.delete("/:type/:id", requireAuth, async (req: AuthRequest, res: Response) => {
  const params = deleteHistoryParamsSchema.safeParse(req.params);
  if (!params.success) {
    return res.status(400).json({ error: "Invalid history item.", code: "VALIDATION_ERROR" });
  }

  try {
    const deleted = await deleteUserHistoryItem(req.user!.id, params.data.type, params.data.id);
    if (!deleted) {
      return res.status(404).json({ error: "History item not found.", code: "NOT_FOUND" });
    }
    return res.status(204).end();
  } catch (error) {
    console.error("Delete history item failed:", error);
    return res.status(500).json({ error: "Could not delete history item.", code: "INTERNAL_ERROR" });
  }
});

export default router;
