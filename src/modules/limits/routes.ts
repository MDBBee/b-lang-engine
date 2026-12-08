import { Router, type Response } from "express"
import { requireAdmin, requireAuth, type AuthRequest } from "../../core/auth/middleware.js"
import {
  ACTIVITY_LABELS,
  LIMIT_ACTIVITIES,
  LIMIT_WINDOWS,
  MAX_UPLOAD_MB_CEILING,
  WINDOW_LABELS,
} from "../../core/limits/activities.js"
import { roleLimitsSchema, uploadCapSchema, userLimitsSchema } from "./validation.js"
import {
  appUploadCapMb,
  listRoleLimits,
  myLimits,
  setAppUploadCapMb,
  setRoleLimits,
  setUserLimits,
  userLimitsForAdmin,
} from "./service.js"

const router = Router()

/**
 * GET /api/role-limits/mine - what the caller themselves is allowed.
 *
 * `requireAuth` alone, and registered before the admin router below: a cap is a fact
 * about the person reading it, and gating it on `requireAdmin` left every learner unable
 * to see their own allowance until the moment it refused them.
 */
router.get("/mine", requireAuth, async (req: AuthRequest, res: Response) => {
  res.json(await myLimits(req.user!.id))
})

/**
 * Everything else governs other people's accounts, so it is not a personal setting.
 *
 * A router of its own rather than a `router.use` on the one above, so the guard cannot
 * reach `/mine` however the routes are later reordered.
 */
const admin = Router()
admin.use(requireAuth, requireAdmin)

admin.get("/", async (_req: AuthRequest, res: Response) => {
  res.json({
    limits: await listRoleLimits(),
    // Sent with the list so the panel's options cannot drift from what the engine accepts.
    activities: LIMIT_ACTIVITIES.map((activity) => ({
      value: activity,
      // The sentence form, as the 429 message reads it. The panel's own column headings
      // are its own: a field name must not depend on this round trip.
      label: ACTIVITY_LABELS[activity],
    })),
    windows: LIMIT_WINDOWS.map((window) => ({ value: window, label: WINDOW_LABELS[window] })),
    // The upload cap is app-wide and sized in megabytes, so it travels beside the rates
    // rather than among them. The ceiling comes too, or the field could offer a number
    // the engine would refuse.
    uploadMb: await appUploadCapMb(),
    uploadCeilingMb: MAX_UPLOAD_MB_CEILING,
  })
})

/** One role's whole row, as the panel saves it. A `null` clears that activity's cap. */
admin.put("/", async (req: AuthRequest, res: Response) => {
  const input = roleLimitsSchema.parse(req.body)
  res.json({ limits: await setRoleLimits(input) })
})

/** The app-wide upload size cap. Applies to admins too — it bounds memory, not budget. */
admin.put("/upload", async (req: AuthRequest, res: Response) => {
  const input = uploadCapSchema.parse(req.body)
  res.json({ uploadMb: await setAppUploadCapMb(input.maxUploadMb) })
})

/** One person's own caps, with their role's beside them so the panel can show both. */
admin.get("/users/:userId", async (req: AuthRequest, res: Response) => {
  res.json(await userLimitsForAdmin(req.params.userId as string))
})

admin.put("/users/:userId", async (req: AuthRequest, res: Response) => {
  const input = userLimitsSchema.parse({ ...req.body, userId: req.params.userId })
  res.json({ overrides: await setUserLimits(input) })
})

router.use(admin)

export default router
