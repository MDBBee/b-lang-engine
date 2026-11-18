import { pgTable, uuid, text, integer, timestamp, jsonb, numeric, index, uniqueIndex, boolean, date } from "drizzle-orm/pg-core"
import { relations } from "drizzle-orm"

export const user = pgTable("user", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  email: text("email").notNull().unique(),
  emailVerified: boolean("email_verified").default(false).notNull(),
  image: text("image"),
  role: text("role").default("user").notNull(),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().$onUpdate(() => new Date()).notNull(),
})

export const session = pgTable("session", {
  id: text("id").primaryKey(),
  expiresAt: timestamp("expires_at").notNull(),
  token: text("token").notNull().unique(),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").$onUpdate(() => new Date()).notNull(),
  ipAddress: text("ip_address"),
  userAgent: text("user_agent"),
  userId: text("user_id").notNull().references(() => user.id, { onDelete: "cascade" }),
})

export const account = pgTable("account", {
  id: text("id").primaryKey(),
  accountId: text("account_id").notNull(),
  providerId: text("provider_id").notNull(),
  userId: text("user_id").notNull().references(() => user.id, { onDelete: "cascade" }),
  accessToken: text("access_token"),
  refreshToken: text("refresh_token"),
  idToken: text("id_token"),
  accessTokenExpiresAt: timestamp("access_token_expires_at"),
  refreshTokenExpiresAt: timestamp("refresh_token_expires_at"),
  scope: text("scope"),
  password: text("password"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").$onUpdate(() => new Date()).notNull(),
})

export const verification = pgTable("verification", {
  id: text("id").primaryKey(),
  identifier: text("identifier").notNull(),
  value: text("value").notNull(),
  expiresAt: timestamp("expires_at").notNull(),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().$onUpdate(() => new Date()).notNull(),
})

export const userRelations = relations(user, ({ many }) => ({
  sessions: many(session),
  accounts: many(account),
}))

export const sessionRelations = relations(session, ({ one }) => ({
  user: one(user, { fields: [session.userId], references: [user.id] }),
}))

export const accountRelations = relations(account, ({ one }) => ({
  user: one(user, { fields: [account.userId], references: [user.id] }),
}))

export const lectures = pgTable("lectures", {
  id: uuid().defaultRandom().primaryKey(),
  userId: text().notNull(),
  name: text().notNull(),
  createdAt: timestamp({ withTimezone: true }).defaultNow().notNull(),
})

export const lectureFiles = pgTable("lecture_files", {
  id: uuid().defaultRandom().primaryKey(),
  lectureId: uuid().notNull().references(() => lectures.id, { onDelete: "cascade" }),
  title: text().notNull(),
  storageKey: text().notNull(),
  status: text().notNull().default("uploading"),
  extractionStatus: text().notNull().default("pending"),
  fileUrls: text().array().notNull().default([]),
  pageCount: integer().notNull(),
  extractedText: text(),
  createdAt: timestamp({ withTimezone: true }).defaultNow().notNull(),
}, (t) => [
  index("lecture_files_lecture_id_idx").on(t.lectureId)
])

export const lectureChunks = pgTable("lecture_chunks", {
  id: uuid().defaultRandom().primaryKey(),
  lectureId: uuid().notNull().references(() => lectures.id, { onDelete: "cascade" }),
  chunkIndex: integer().notNull(),
  text: text().notNull(),
  tokenCount: integer().notNull(),
  createdAt: timestamp({ withTimezone: true }).defaultNow().notNull(),
}, (t) => [
  index("lecture_chunks_lecture_id_idx").on(t.lectureId)
])

export const lectureImages = pgTable("lecture_images", {
  id: uuid().defaultRandom().primaryKey(),
  lectureFileId: uuid().notNull().references(() => lectureFiles.id, { onDelete: "cascade" }),
  imageUrl: text().notNull(),
  ocrText: text(),
  visionDescription: text(),
  pageNumber: integer().notNull(),
  createdAt: timestamp({ withTimezone: true }).defaultNow().notNull(),
}, (t) => [
  index("lecture_images_lecture_file_id_idx").on(t.lectureFileId)
])

export const tutorials = pgTable("tutorials", {
  id: uuid().defaultRandom().primaryKey(),
  lectureId: uuid().notNull().references(() => lectures.id, { onDelete: "cascade" }).unique(),
  content: text().notNull(),
  previousContent: text(),
  generatedAt: timestamp({ withTimezone: true }).defaultNow().notNull(),
})

export const notes = pgTable("notes", {
  id: uuid().defaultRandom().primaryKey(),
  userId: text().notNull(),
  lectureId: uuid().references(() => lectures.id, { onDelete: "set null" }),
  title: text().notNull(),
  content: text().notNull(),
  type: text().notNull().default("custom"),
  createdAt: timestamp({ withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp({ withTimezone: true }).defaultNow().notNull(),
})

export const testSessions = pgTable("test_sessions", {
  id: uuid().defaultRandom().primaryKey(),
  userId: text().notNull(),
  lectureId: uuid().notNull().references(() => lectures.id, { onDelete: "cascade" }),
  level: text().notNull(),
  subtest: text().notNull(),
  status: text().notNull().default("pending"),
  startedAt: timestamp({ withTimezone: true }).defaultNow().notNull(),
  completedAt: timestamp({ withTimezone: true }),
  score: integer(),
})

export const testQuestions = pgTable("test_questions", {
  id: uuid().defaultRandom().primaryKey(),
  sessionId: uuid().notNull().references(() => testSessions.id, { onDelete: "cascade" }),
  questionType: text().notNull(),
  question: text().notNull(),
  passage: text(),
  options: jsonb(),
  correctAnswer: text().notNull(),
  userAnswer: text(),
  score: integer(),
  feedback: text(),
}, (t) => [
  index("test_questions_session_id_idx").on(t.sessionId)
])

export const chatbotConversations = pgTable("chatbot_conversations", {
  id: uuid().defaultRandom().primaryKey(),
  userId: text().notNull(),
  createdAt: timestamp({ withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp({ withTimezone: true }).defaultNow().notNull(),
})

export const chatbotMessages = pgTable("chatbot_messages", {
  id: uuid().defaultRandom().primaryKey(),
  conversationId: uuid().notNull().references(() => chatbotConversations.id, { onDelete: "cascade" }),
  role: text().notNull(),
  content: text().notNull(),
  lectureId: uuid().references(() => lectures.id, { onDelete: "set null" }),
  createdAt: timestamp({ withTimezone: true }).defaultNow().notNull(),
}, (t) => [
  index("chatbot_messages_conversation_id_idx").on(t.conversationId)
])

export const vocabularyCollections = pgTable("vocabulary_collections", {
  id: uuid().defaultRandom().primaryKey(),
  userId: text("user_id").notNull().references(() => user.id, { onDelete: "cascade" }),
  name: text().notNull(),
  createdAt: timestamp({ withTimezone: true }).defaultNow().notNull(),
}, (t) => [
  index("vocabulary_collections_user_id_idx").on(t.userId),
])

export const vocabulary = pgTable("vocabulary", {
  id: uuid().defaultRandom().primaryKey(),
  userId: text().notNull(),
  collectionId: uuid("collection_id").references(() => vocabularyCollections.id, { onDelete: "set null" }),
  word: text().notNull(),
  context: text().notNull(),
  translation: text().notNull(),
  repetitions: integer().default(0).notNull(),
  easeFactor: numeric().default("2.5").notNull(),
  interval: integer().default(0).notNull(),
  nextReview: timestamp({ withTimezone: true }).notNull(),
  lastReviewed: timestamp({ withTimezone: true }),
  createdAt: timestamp({ withTimezone: true }).defaultNow().notNull(),
}, (t) => [
  index("vocabulary_user_id_idx").on(t.userId),
  index("vocabulary_next_review_idx").on(t.nextReview)
])

export const progressSummary = pgTable("progress_summary", {
  id: uuid().defaultRandom().primaryKey(),
  userId: text().notNull().unique(),
  xp: integer().default(0).notNull(),
  streak: integer().default(0).notNull(),
  lastActiveDate: date(),
  readingLevel: integer().default(1).notNull(),
  writingLevel: integer().default(1).notNull(),
  listeningLevel: integer().default(1).notNull(),
  speakingLevel: integer().default(1).notNull(),
  spellingLevel: integer().default(1).notNull(),
  updatedAt: timestamp({ withTimezone: true }).defaultNow().notNull(),
})

export const appSettings = pgTable("app_settings", {
  id: uuid().defaultRandom().primaryKey(),
  userId: text().notNull().unique(),
  defaultProvider: text().notNull().default("openrouter"),
  defaultModel: text().notNull().default("openrouter/free"),
  updatedAt: timestamp({ withTimezone: true }).defaultNow().notNull(),
})

export const taxiExamSets = pgTable("taxi_exam_sets", {
  id: uuid().defaultRandom().primaryKey(),
  userId: text("user_id").notNull().references(() => user.id, { onDelete: "cascade" }),
  title: text().notNull(),
  difficulty: text().notNull(),
  provider: text().notNull().default("openrouter"),
  model: text().notNull(),
  questionCount: integer("question_count").notNull(),
  customPrompt: text("custom_prompt"),
  status: text().notNull().default("draft"),
  sourceSetId: uuid("source_set_id"),
  questions: jsonb().notNull(),
  duplicateWarnings: jsonb("duplicate_warnings"),
  semanticDuplicateCheck: boolean("semantic_duplicate_check").notNull().default(false),
  generationStatus: text("generation_status").notNull().default("generating"), // generating, complete, partial, failed
  bankSectionId: text("bank_section_id"),
  createdAt: timestamp({ withTimezone: true }).defaultNow().notNull(),
  acceptedAt: timestamp({ withTimezone: true }),
}, (t) => [
  index("taxi_exam_sets_user_created_idx").on(t.userId, t.createdAt),
  index("taxi_exam_sets_user_status_idx").on(t.userId, t.status),
  index("taxi_exam_sets_user_bank_section_idx").on(t.userId, t.bankSectionId, t.createdAt),
])

export const taxiExamQuestionBank = pgTable("taxi_exam_question_bank", {
  id: uuid().defaultRandom().primaryKey(),
  sectionId: text("section_id").notNull(),
  difficulty: text().notNull().default("normal"),
  questionId: text("question_id").notNull(),
  question: jsonb().notNull(),
  sourceSetId: uuid("source_set_id"), // Nullable for direct-to-bank generation
  sourceQuestionId: text("source_question_id").notNull(),
  createdBy: text("created_by").notNull().references(() => user.id, { onDelete: "restrict" }),
  acceptedAt: timestamp("accepted_at", { withTimezone: true }).defaultNow().notNull(),
  status: text().notNull().default("published"),
}, (t) => [
  uniqueIndex("taxi_exam_question_bank_source_question_uq").on(t.sourceSetId, t.sourceQuestionId),
  index("taxi_exam_question_bank_section_status_idx").on(t.sectionId, t.status),
  index("taxi_exam_question_bank_section_status_accepted_idx").on(t.sectionId, t.status, t.acceptedAt),
  index("taxi_exam_question_bank_section_difficulty_status_idx").on(t.sectionId, t.difficulty, t.status),
  index("taxi_exam_question_bank_accepted_at_idx").on(t.acceptedAt),
])

export const taxiExamQuestionHelp = pgTable("taxi_exam_question_help", {
  id: uuid().defaultRandom().primaryKey(),
  setId: uuid("set_id").notNull().references(() => taxiExamSets.id, { onDelete: "cascade" }),
  questionId: text("question_id").notNull(),
  englishTranslation: text("english_translation"),
  questionBreakdown: jsonb("question_breakdown"),
  optionBreakdowns: jsonb("option_breakdowns"),
  createdAt: timestamp({ withTimezone: true }).defaultNow().notNull(),
}, (t) => [
  index("taxi_exam_question_help_set_question_idx").on(t.setId, t.questionId),
])

export const taxiExamAttempts = pgTable("taxi_exam_attempts", {
  id: uuid().defaultRandom().primaryKey(),
  userId: text("user_id").notNull().references(() => user.id, { onDelete: "cascade" }),
  setId: uuid("set_id").notNull().references(() => taxiExamSets.id, { onDelete: "cascade" }),
  status: text().notNull().default("in_progress"),
  timeLimitMinutes: integer("time_limit_minutes").notNull().default(0),
  currentQuestionIndex: integer("current_question_index").notNull().default(0),
  answers: jsonb().notNull(),
  startedAt: timestamp({ withTimezone: true }).defaultNow().notNull(),
  deadlineAt: timestamp({ withTimezone: true }),
  pausedAt: timestamp({ withTimezone: true }),
  remainingSeconds: integer("remaining_seconds"),
  finishedAt: timestamp({ withTimezone: true }),
  correctCount: integer("correct_count"),
  updatedAt: timestamp({ withTimezone: true }).defaultNow().notNull(),
}, (t) => [
  index("taxi_exam_attempts_user_status_idx").on(t.userId, t.status),
  index("taxi_exam_attempts_set_id_idx").on(t.setId),
])

export const appSettingsRelations = relations(appSettings, ({ one }) => ({
  user: one(user, { fields: [appSettings.userId], references: [user.id] }),
}))

export const lecturesRelations = relations(lectures, ({ many, one }) => ({
  files: many(lectureFiles),
  chunks: many(lectureChunks),
  tutorial: one(tutorials),
  notes: many(notes),
}))

export const notesRelations = relations(notes, ({ one }) => ({
  lecture: one(lectures, {
    fields: [notes.lectureId],
    references: [lectures.id],
  }),
}))

export const lectureFilesRelations = relations(lectureFiles, ({ one, many }) => ({
  lecture: one(lectures, {
    fields: [lectureFiles.lectureId],
    references: [lectures.id],
  }),
  images: many(lectureImages),
}))

export const lectureChunksRelations = relations(lectureChunks, ({ one }) => ({
  lecture: one(lectures, {
    fields: [lectureChunks.lectureId],
    references: [lectures.id],
  }),
}))

export const lectureImagesRelations = relations(lectureImages, ({ one }) => ({
  file: one(lectureFiles, {
    fields: [lectureImages.lectureFileId],
    references: [lectureFiles.id],
  }),
}))

export const tutorialsRelations = relations(tutorials, ({ one }) => ({
  lecture: one(lectures, {
    fields: [tutorials.lectureId],
    references: [lectures.id],
  }),
}))

export const testSessionsRelations = relations(testSessions, ({ many }) => ({
  questions: many(testQuestions),
}))

export const testQuestionsRelations = relations(testQuestions, ({ one }) => ({
  session: one(testSessions, {
    fields: [testQuestions.sessionId],
    references: [testSessions.id],
  }),
}))

export const chatbotConversationsRelations = relations(chatbotConversations, ({ many }) => ({
  messages: many(chatbotMessages),
}))

export const chatbotMessagesRelations = relations(chatbotMessages, ({ one }) => ({
  conversation: one(chatbotConversations, {
    fields: [chatbotMessages.conversationId],
    references: [chatbotConversations.id],
  }),
}))
