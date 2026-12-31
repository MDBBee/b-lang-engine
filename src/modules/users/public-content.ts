import { and, eq, inArray, sql } from "drizzle-orm"
import { db } from "../../core/database/index.js"
import {
  lectures,
  taxiExamQuestionBank,
  testSessions,
  ykiTasks,
} from "../../core/database/schema.js"
import { nameTag } from "../../core/name-tag.js"

type Transaction = Parameters<Parameters<typeof db.transaction>[0]>[0]

async function renameClashes(
  tx: Transaction,
  table: typeof lectures | typeof testSessions,
  fromId: string,
  toId: string,
) {
  const taken = tx.select({ name: table.name }).from(table).where(eq(table.userId, toId))
  const clashes = await tx
    .select({ id: table.id })
    .from(table)
    .where(and(eq(table.userId, fromId), eq(table.isDefault, true), inArray(table.name, taken)))
  if (clashes.length === 0) return

  await tx
    .update(table)
    .set({ name: sql`${table.name} || ${` ${nameTag()}`}` })
    .where(
      inArray(
        table.id,
        clashes.map((row) => row.id),
      ),
    )
}

export async function handOverPublicContent(tx: Transaction, fromId: string, toId: string) {
  await tx
    .update(taxiExamQuestionBank)
    .set({ createdBy: toId })
    .where(eq(taxiExamQuestionBank.createdBy, fromId))
  await tx.update(ykiTasks).set({ createdBy: toId }).where(eq(ykiTasks.createdBy, fromId))

  await renameClashes(tx, lectures, fromId, toId)
  await tx
    .update(lectures)
    .set({ userId: toId })
    .where(and(eq(lectures.userId, fromId), eq(lectures.isDefault, true)))

  await renameClashes(tx, testSessions, fromId, toId)
  await tx
    .update(testSessions)
    .set({ userId: toId, templateId: null })
    .where(and(eq(testSessions.userId, fromId), eq(testSessions.isDefault, true)))
}
