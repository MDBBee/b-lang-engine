import { Request, Response, NextFunction } from "express";
import { auth } from "./auth.js";
import { fromNodeHeaders } from "better-auth/node";

export interface AuthRequest extends Request {
  user?: {
    id: string;
    email: string;
    name?: string | null;
    image?: string | null;
    role?: string | null;
  };
}

export async function requireAuth(req: AuthRequest, res: Response, next: NextFunction) {
  const session = await auth.api.getSession({
    headers: fromNodeHeaders(req.headers),
  });

  if (!session) {
    return res.status(401).json({
      error: "Unauthorized",
      code: "UNAUTHORIZED",
    });
  }

  req.user = session.user;
  next();
}

export function requireAdmin(req: AuthRequest, res: Response, next: NextFunction) {
  if (req.user?.role !== "admin") {
    return res.status(403).json({
      error: "Admin access required",
      code: "FORBIDDEN",
    });
  }

  next();
}
