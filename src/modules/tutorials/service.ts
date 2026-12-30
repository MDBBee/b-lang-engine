import { eq } from "drizzle-orm"
import { db } from "../../core/database/index.js"
import { lectures, tutorials } from "../../core/database/schema.js"
import { verifyLectureAccess } from "../lectures/service.js"
import { canManageTutorial } from "./permissions.js"

export class TutorialError extends Error {
  constructor(
    message: string,
    public code: string,
    public status: number = 400,
  ) {
    super(message)
    this.name = "TutorialError"
  }
}

export async function getTutorial(lectureId: string, userId: string) {
  const accessible = await verifyLectureAccess(userId, lectureId)
  if (!accessible) return null

  const [tutorial] = await db
    .select()
    .from(tutorials)
    .where(eq(tutorials.lectureId, lectureId))
    .limit(1)

  return tutorial || null
}

export async function updateTutorialContent(
  lectureId: string,
  userId: string,
  content: string,
  isAdmin = false,
) {
  const [lecture] = await db.select().from(lectures).where(eq(lectures.id, lectureId)).limit(1)
  if (!lecture || !canManageTutorial(lecture, userId, isAdmin)) {
    throw new TutorialError("Lecture not found", "LECTURE_NOT_FOUND", 404)
  }

  const [existing] = await db
    .select()
    .from(tutorials)
    .where(eq(tutorials.lectureId, lectureId))
    .limit(1)

  if (!existing) throw new TutorialError("Tutorial not found", "TUTORIAL_NOT_FOUND", 404)

  const [updated] = await db
    .update(tutorials)
    .set({ content, generatedAt: new Date() })
    .where(eq(tutorials.lectureId, lectureId))
    .returning()

  return updated
}

export type LectureRow = typeof lectures.$inferSelect
