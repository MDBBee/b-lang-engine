import type { Response, NextFunction } from "express"
import type { AuthRequest } from "../../core/auth/middleware.js"
import type { LimitActivity } from "../../core/limits/activities.js"
import { assertWithinLimit } from "./service.js"

export function enforceRoleLimit(activity: LimitActivity) {
  return async (req: AuthRequest, _res: Response, next: NextFunction) => {
    await assertWithinLimit(req.user!.id, activity)
    next()
  }
}
