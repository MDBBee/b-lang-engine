/**
 * The admin view of content shared with every user: the lectures and tests flagged
 * `isDefault`, wherever they came from and whoever owns them.
 *
 * Sharing itself is toggled on the lectures and tests modules; this module only reads
 * the combined list and deletes an entry outright, which is the one thing those
 * owner-scoped routes deliberately refuse to do while a row is shared. It also exposes a
 * small count for non-admin study statistics.
 */
import { and, count, eq, inArray, isNotNull, ne } from "drizzle-orm"
import { db } from "../../core/database/index.js"
import {
  lectureFiles,
  lectures,
  testQuestions,
  testSessions,
  user,
} from "../../core/database/schema.js"
import { purgeLecture } from "../lectures/service.js"
import { forgetUnusedAudio } from "../tests/audio-cleanup.js"

export type SharedEntry = {
  id: string
  kind: "lecture" | "test"
  name: string
  owner: string | null
  /** Files for a lecture; copies taken by users for a test. */
  detail: number
  createdAt: string
}

/** Every shared lecture and test, lectures first, newest first within each kind. */
export async function listSharedContent(): Promise<SharedEntry[]> {
  const [sharedLectures, sharedTests] = await Promise.all([
    db
      .select({
        id: lectures.id,
        name: lectures.name,
        owner: user.email,
        createdAt: lectures.createdAt,
      })
      .from(lectures)
      .leftJoin(user, eq(lectures.userId, user.id))
      // The taxi study lecture is `isDefault` but is not ordinary public content: keep it
      // out so an admin cannot unpublish it here and lock every learner out of it.
      .where(and(eq(lectures.isDefault, true), ne(lectures.source, "taxi"))),
    db
      .select({
        id: testSessions.id,
        name: testSessions.name,
        owner: user.email,
        createdAt: testSessions.startedAt,
      })
      .from(testSessions)
      .leftJoin(user, eq(testSessions.userId, user.id))
      .where(eq(testSessions.isDefault, true)),
  ])

  const fileCounts = sharedLectures.length
    ? await db
        .select({ lectureId: lectureFiles.lectureId, c: count() })
        .from(lectureFiles)
        .where(
          inArray(
            lectureFiles.lectureId,
            sharedLectures.map((row) => row.id),
          ),
        )
        .groupBy(lectureFiles.lectureId)
    : []
  const filesByLecture = new Map(fileCounts.map((row) => [row.lectureId, Number(row.c)]))

  const copyCounts = sharedTests.length
    ? await db
        .select({ templateId: testSessions.templateId, c: count() })
        .from(testSessions)
        .where(
          and(
            isNotNull(testSessions.templateId),
            inArray(
              testSessions.templateId,
              sharedTests.map((row) => row.id),
            ),
          ),
        )
        .groupBy(testSessions.templateId)
    : []
  const copiesByTest = new Map(copyCounts.map((row) => [row.templateId, Number(row.c)]))

  const entries: SharedEntry[] = [
    ...sharedLectures.map((row) => ({
      id: row.id,
      kind: "lecture" as const,
      name: row.name,
      owner: row.owner ?? null,
      detail: filesByLecture.get(row.id) ?? 0,
      createdAt: row.createdAt.toISOString(),
    })),
    ...sharedTests.map((row) => ({
      id: row.id,
      kind: "test" as const,
      name: row.name,
      owner: row.owner ?? null,
      detail: copiesByTest.get(row.id) ?? 0,
      createdAt: row.createdAt.toISOString(),
    })),
  ]
  return entries.sort((a, b) =>
    a.kind === b.kind ? b.createdAt.localeCompare(a.createdAt) : a.kind === "lecture" ? -1 : 1,
  )
}

/** How much public content exists, for the study-statistics box. */
export async function countSharedContent() {
  const [lectureRow] = await db
    .select({ c: count() })
    .from(lectures)
    .where(and(eq(lectures.isDefault, true), ne(lectures.source, "taxi")))
  const [testRow] = await db
    .select({ c: count() })
    .from(testSessions)
    .where(eq(testSessions.isDefault, true))

  return {
    lectures: Number(lectureRow?.c ?? 0),
    tests: Number(testRow?.c ?? 0),
  }
}

/**
 * Delete a shared lecture, S3 objects and all.
 *
 * Returns null when it is not shared, so an admin cannot reach somebody's private
 * lecture through this surface. Tests generated from it survive.
 */
export async function deleteSharedLecture(lectureId: string) {
  const [lecture] = await db
    .select({ id: lectures.id })
    .from(lectures)
    .where(and(eq(lectures.id, lectureId), eq(lectures.isDefault, true)))
    .limit(1)
  if (!lecture) return null

  await purgeLecture(lectureId)
  return true
}

/**
 * Delete a shared test template.
 *
 * The copies people already took stay: their `templateId` is set-null, not cascaded, so
 * nobody loses their own answers because a template was retired.
 */
export async function deleteSharedTest(testId: string) {
  // The template's own recordings, read before its rows go. The copies people already took
  // carry the same `audioKey` values, and their rows survive this delete, so
  // `forgetUnusedAudio` will correctly leave those objects alone — which is the whole
  // reason it asks rather than deleting what it is handed.
  const audioKeys = await db
    .select({ audioKey: testQuestions.audioKey })
    .from(testQuestions)
    .innerJoin(testSessions, eq(testQuestions.sessionId, testSessions.id))
    .where(and(eq(testSessions.id, testId), eq(testSessions.isDefault, true)))

  const deleted = await db
    .delete(testSessions)
    .where(and(eq(testSessions.id, testId), eq(testSessions.isDefault, true)))
    .returning({ id: testSessions.id })
  if (!deleted.length) return null

  await forgetUnusedAudio(audioKeys.map((row) => row.audioKey))
  return true
}
