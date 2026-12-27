import { Router, type Response } from "express"
import { requireAdmin, requireAuth, type AuthRequest } from "../../core/auth/middleware.js"
import {
  ACTIVITY_LABELS,
  LIMIT_ACTIVITIES,
  LIMIT_WINDOWS,
  MAX_RECORDING_SECONDS_CEILING,
  MAX_UPLOAD_MB_CEILING,
  WINDOW_LABELS,
} from "../../core/limits/activities.js"
import {
  recordingCapSchema,
  roleLimitsSchema,
  uploadCapSchema,
  userLimitsSchema,
} from "./validation.js"
import {
  appMaxRecordingSeconds,
  appUploadCapMb,
  listRoleLimits,
  myLimits,
  setAppMaxRecordingSeconds,
  setAppUploadCapMb,
  setRoleLimits,
  setUserLimits,
  userLimitsForAdmin,
} from "./service.js"

const router = Router()

router.get("/mine", requireAuth, async (req: AuthRequest, res: Response) => {
  res.json(await myLimits(req.user!.id))
})

const admin = Router()
admin.use(requireAuth, requireAdmin)

admin.get("/", async (_req: AuthRequest, res: Response) => {
  res.json({
    limits: await listRoleLimits(),
    activities: LIMIT_ACTIVITIES.map((activity) => ({
      value: activity,
      label: ACTIVITY_LABELS[activity],
    })),
    windows: LIMIT_WINDOWS.map((window) => ({ value: window, label: WINDOW_LABELS[window] })),
    uploadMb: await appUploadCapMb(),
    uploadCeilingMb: MAX_UPLOAD_MB_CEILING,
    recordingSeconds: await appMaxRecordingSeconds(),
    recordingCeilingSeconds: MAX_RECORDING_SECONDS_CEILING,
  })
})

admin.put("/", async (req: AuthRequest, res: Response) => {
  const input = roleLimitsSchema.parse(req.body)
  res.json({ limits: await setRoleLimits(input) })
})

admin.put("/upload", async (req: AuthRequest, res: Response) => {
  const input = uploadCapSchema.parse(req.body)
  res.json({ uploadMb: await setAppUploadCapMb(input.maxUploadMb) })
})

admin.put("/recording", async (req: AuthRequest, res: Response) => {
  const input = recordingCapSchema.parse(req.body)
  res.json({ recordingSeconds: await setAppMaxRecordingSeconds(input.maxRecordingSeconds) })
})

admin.get("/users/:userId", async (req: AuthRequest, res: Response) => {
  res.json(await userLimitsForAdmin(req.params.userId as string))
})

admin.put("/users/:userId", async (req: AuthRequest, res: Response) => {
  const input = userLimitsSchema.parse({ ...req.body, userId: req.params.userId })
  res.json({ overrides: await setUserLimits(input) })
})

router.use(admin)

export default router
