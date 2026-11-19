import { Router } from "express";
import type { Response } from "express";
import { requireAuth, type AuthRequest } from "../../core/auth/middleware.js";
import { getUserHistory } from "./service.js";

const router = Router();

router.get("/", requireAuth, async (req: AuthRequest, res: Response) => {
  try {
    const history = await getUserHistory(req.user!.id);
    res.json(history);
  } catch (error) {
    console.error("Get user history failed:", error);
    res.status(500).json({ error: "Could not load history.", code: "INTERNAL_ERROR" });
  }
});

export default router;
