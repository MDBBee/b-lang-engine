import type { Response, NextFunction } from "express"
import type { AuthRequest } from "../../core/auth/middleware.js"
import type { LimitActivity } from "../../core/limits/activities.js"
import { assertWithinLimit } from "./service.js"

/**
 * Refuses the request with 429 when the caller has used up this activity's allowance.
 *
 * Middleware rather than a check inside the handler, so the refusal happens before any
 * route has written a byte — the streaming routes cannot report an error once their
 * headers are out. Express 5 forwards an async middleware's throw to the terminal
 * handler, so no `next(err)` is needed. Must follow `requireAuth`.
 */
export function enforceRoleLimit(activity: LimitActivity) {
  return async (req: AuthRequest, _res: Response, next: NextFunction) => {
    await assertWithinLimit(req.user!.id, activity)
    next()
  }
}
