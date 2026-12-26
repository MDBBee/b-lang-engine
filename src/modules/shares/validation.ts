import { z } from "zod"

export const SHARE_KINDS = ["lecture", "test", "taxi-set"] as const

export const createShareSchema = z.object({
  kind: z.enum(SHARE_KINDS),
  contentId: z.uuid("That content id is not valid."),
  email: z.string().trim().email("Enter the email address of the person to share with."),
  note: z.string().trim().max(500, "Keep the message under 500 characters.").optional(),
})

export const respondSchema = z.object({ accept: z.boolean() })

export const seenSchema = z.object({ ids: z.array(z.uuid()).max(200).optional() })
