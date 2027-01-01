import {
  pgTable,
  uuid,
  text,
  integer,
  timestamp,
  jsonb,
  numeric,
  index,
  uniqueIndex,
  boolean,
  date,
} from "drizzle-orm/pg-core"
import { relations, sql } from "drizzle-orm"

export const user = pgTable("user", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  email: text("email").notNull().unique(),
  emailVerified: boolean("email_verified").default(false).notNull(),
  image: text("image"),
  role: text("role").default("user").notNull(),
  blockedAt: timestamp("blocked_at"),
  blockedUntil: timestamp("blocked_until"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at")
    .defaultNow()
    .$onUpdate(() => new Date())
    .notNull(),
})

export const session = pgTable("session", {
  id: text("id").primaryKey(),
  expiresAt: timestamp("expires_at").notNull(),
  token: text("token").notNull().unique(),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at")
    .$onUpdate(() => new Date())
    .notNull(),
  ipAddress: text("ip_address"),
  userAgent: text("user_agent"),
  userId: text("user_id")
    .notNull()
    .references(() => user.id, { onDelete: "cascade" }),
})

export const account = pgTable("account", {
  id: text("id").primaryKey(),
  accountId: text("account_id").notNull(),
  providerId: text("provider_id").notNull(),
  userId: text("user_id")
    .notNull()
    .references(() => user.id, { onDelete: "cascade" }),
  accessToken: text("access_token"),
  refreshToken: text("refresh_token"),
  idToken: text("id_token"),
  accessTokenExpiresAt: timestamp("access_token_expires_at"),
  refreshTokenExpiresAt: timestamp("refresh_token_expires_at"),
  scope: text("scope"),
  password: text("password"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at")
    .$onUpdate(() => new Date())
    .notNull(),
})

export const verification = pgTable("verification", {
  id: text("id").primaryKey(),
  identifier: text("identifier").notNull(),
  value: text("value").notNull(),
  expiresAt: timestamp("expires_at").notNull(),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at")
    .defaultNow()
    .$onUpdate(() => new Date())
    .notNull(),
})

export const deviceCode = pgTable("device_code", {
  id: text("id").primaryKey(),
  deviceCode: text("device_code").notNull().unique(),
  userCode: text("user_code").notNull().unique(),
  userId: text("user_id").references(() => user.id, { onDelete: "cascade" }),
  expiresAt: timestamp("expires_at").notNull(),
  status: text("status").notNull(),
  lastPolledAt: timestamp("last_polled_at"),
  pollingInterval: integer("polling_interval"),
  clientId: text("client_id"),
  scope: text("scope"),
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

export const lectures = pgTable(
  "lectures",
  {
    id: uuid().defaultRandom().primaryKey(),
    userId: text().notNull(),
    name: text().notNull(),
    source: text().notNull().default("upload"),
    scenario: text(),
    scenarioDescription: text(),
    scenarioPages: integer(),
    difficulty: text().notNull().default("normal"),
    generationError: text(),
    isDefault: boolean("is_default").notNull().default(false),
    createdAt: timestamp({ withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [uniqueIndex("lectures_user_id_name_key").on(t.userId, t.name)],
)

export const lectureFiles = pgTable(
  "lecture_files",
  {
    id: uuid().defaultRandom().primaryKey(),
    lectureId: uuid()
      .notNull()
      .references(() => lectures.id, { onDelete: "cascade" }),
    title: text().notNull(),
    storageKey: text().notNull(),
    status: text().notNull().default("uploading"),
    extractionStatus: text().notNull().default("pending"),
    fileUrls: text().array().notNull().default([]),
    pageCount: integer().notNull(),
    extractedText: text(),
    createdAt: timestamp({ withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [index("lecture_files_lecture_id_idx").on(t.lectureId)],
)

export const lectureImages = pgTable(
  "lecture_images",
  {
    id: uuid().defaultRandom().primaryKey(),
    lectureFileId: uuid()
      .notNull()
      .references(() => lectureFiles.id, { onDelete: "cascade" }),
    imageUrl: text().notNull(),
    ocrText: text(),
    visionDescription: text(),
    pageNumber: integer().notNull(),
    createdAt: timestamp({ withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [index("lecture_images_lecture_file_id_idx").on(t.lectureFileId)],
)

export const lectureAudio = pgTable(
  "lecture_audio",
  {
    id: uuid().defaultRandom().primaryKey(),
    lectureId: uuid()
      .notNull()
      .references(() => lectures.id, { onDelete: "cascade" }),
    storageKey: text().notNull().unique(),
    createdAt: timestamp({ withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [index("lecture_audio_lecture_id_idx").on(t.lectureId)],
)

export const tutorials = pgTable("tutorials", {
  id: uuid().defaultRandom().primaryKey(),
  lectureId: uuid()
    .notNull()
    .references(() => lectures.id, { onDelete: "cascade" })
    .unique(),
  content: text().notNull(),
  previousContent: text(),
  generatedAt: timestamp({ withTimezone: true }).defaultNow().notNull(),
})

export const tutorialTranslations = pgTable("tutorial_translations", {
  id: uuid().defaultRandom().primaryKey(),
  tutorialId: uuid("tutorial_id")
    .notNull()
    .references(() => tutorials.id, { onDelete: "cascade" })
    .unique(),
  contentHash: text("content_hash").notNull(),
  blocks: jsonb().notNull(),
  model: text(),
  createdAt: timestamp({ withTimezone: true }).defaultNow().notNull(),
})

export const testSessions = pgTable(
  "test_sessions",
  {
    id: uuid().defaultRandom().primaryKey(),
    userId: text().notNull(),
    lectureId: uuid().references(() => lectures.id, { onDelete: "set null" }),
    name: text().notNull(),
    difficulty: text().notNull().default("normal"),
    subtest: text().notNull(),
    skills: jsonb().$type<string[]>(),
    status: text().notNull().default("pending"),
    isDefault: boolean("is_default").notNull().default(false),
    templateId: uuid("template_id").references((): any => testSessions.id, {
      onDelete: "set null",
    }),
    startedAt: timestamp({ withTimezone: true }).defaultNow().notNull(),
    completedAt: timestamp({ withTimezone: true }),
    score: integer(),
  },
  (t) => [
    uniqueIndex("test_sessions_user_id_name_key").on(t.userId, t.name),
    uniqueIndex("test_sessions_user_template_uq").on(t.userId, t.templateId),
  ],
)

export const testQuestions = pgTable(
  "test_questions",
  {
    id: uuid().defaultRandom().primaryKey(),
    sessionId: uuid()
      .notNull()
      .references(() => testSessions.id, { onDelete: "cascade" }),
    subtest: text(),
    questionType: text().notNull(),
    question: text().notNull(),
    passage: text(),
    options: jsonb(),
    correctAnswer: text().notNull(),
    userAnswer: text(),
    isSkipped: boolean("is_skipped").notNull().default(false),
    score: integer(),
    feedback: text(),
    feedbackTranslation: jsonb(),
    audioKey: text(),
    situation: text(),
  },
  (t) => [index("test_questions_session_id_idx").on(t.sessionId)],
)

export const vocabularyCollections = pgTable(
  "vocabulary_collections",
  {
    id: uuid().defaultRandom().primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    name: text().notNull(),
    createdAt: timestamp({ withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [index("vocabulary_collections_user_id_idx").on(t.userId)],
)

export const vocabularyWords = pgTable("vocabulary_words", {
  id: uuid().defaultRandom().primaryKey(),
  word: text().notNull().unique(),
  translation: text().default("").notNull(),
  shallowBreakdown: text("shallow_breakdown"),
  deepBreakdown: text("deep_breakdown"),
  createdAt: timestamp({ withTimezone: true }).defaultNow().notNull(),
})

export const vocabulary = pgTable(
  "vocabulary",
  {
    id: uuid().defaultRandom().primaryKey(),
    userId: text().notNull(),
    collectionId: uuid("collection_id").references(() => vocabularyCollections.id, {
      onDelete: "set null",
    }),
    wordId: uuid("word_id").references(() => vocabularyWords.id, { onDelete: "cascade" }),
    word: text().notNull(),
    context: text().notNull(),
    translation: text().notNull(),
    breakdown: text(),
    breakdownDepth: text("breakdown_depth"),
    repetitions: integer().default(0).notNull(),
    easeFactor: numeric().default("2.5").notNull(),
    interval: integer().default(0).notNull(),
    nextReview: timestamp({ withTimezone: true }).notNull(),
    lastReviewed: timestamp({ withTimezone: true }),
    createdAt: timestamp({ withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    index("vocabulary_user_id_idx").on(t.userId),
    index("vocabulary_next_review_idx").on(t.nextReview),
    index("vocabulary_word_id_idx").on(t.wordId),
    uniqueIndex("vocabulary_user_word_uq").on(t.userId, t.wordId),
  ],
)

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
  defaultModel: text().notNull(),
  defaultThinking: text(),
  generateProvider: text().notNull().default("openrouter"),
  generateModel: text(),
  generateThinking: text(),
  translateProvider: text().notNull().default("openrouter"),
  translateModel: text(),
  translateThinking: text(),
  ttsProvider: text().notNull().default("openrouter"),
  ttsModel: text(),
  ttsVoice: text(),
  ttsVoiceAlt: text(),
  sttProvider: text().notNull().default("device"),
  sttModel: text(),
  jobRetentionDays: integer(),
  maxUploadMb: integer(),
  maxRecordingSeconds: integer(),
  jobGenerateConcurrency: integer(),
  jobOcrConcurrency: integer(),
  jobVoiceConcurrency: integer(),
  parserWorkers: integer(),
  ttsThreads: integer(),
  voiceSlots: integer(),
  sttSlots: integer(),
  rateLimitEnabled: boolean(),
  authBypassEnabled: boolean(),
  sttServiceEnabled: boolean(),
  updatedAt: timestamp({ withTimezone: true }).defaultNow().notNull(),
})

export const llmModels = pgTable("llm_models", {
  id: uuid().defaultRandom().primaryKey(),
  provider: text().notNull(),
  value: text().notNull().unique(),
  application: text().notNull().default("text-vision"),
  label: text().notNull(),
  contextWindow: integer().notNull(),
  declaredToolCalling: boolean().default(false).notNull(),
  declaredStructuredOutputs: boolean().default(false).notNull(),
  declaredVision: boolean().default(false).notNull(),
  declaredReasoning: boolean(),
  declaredTemperature: boolean(),
  declaredTtsParams: jsonb(),
  declaredAt: timestamp({ withTimezone: true }),
  probedToolCalling: text(),
  probedStructuredOutputs: text(),
  probedVision: text(),
  probedStreaming: text(),
  probedTts: text(),
  probeNotes: jsonb(),
  probedAt: timestamp({ withTimezone: true }),
  pricingIn: numeric(),
  pricingOut: numeric(),
  vendor: text().notNull().default(""),
  apiKeyEnv: text().notNull().default("OPENROUTER_API_KEY"),
  disabledFor: text().array().notNull().default([]),
  proLocked: boolean().notNull().default(true),
  userLocked: boolean().notNull().default(true),
  taxiExamBaseline: text().notNull().default("unmeasured"),
  sortOrder: integer().notNull().default(0),
  createdAt: timestamp({ withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp({ withTimezone: true })
    .defaultNow()
    .$onUpdate(() => new Date())
    .notNull(),
})

export const taxiExamSets = pgTable(
  "taxi_exam_sets",
  {
    id: uuid().defaultRandom().primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    title: text().notNull(),
    difficulty: text().notNull(),
    provider: text().notNull().default("openrouter"),
    model: text().notNull(),
    questionCount: integer("question_count").notNull(),
    customPrompt: text("custom_prompt"),
    status: text().notNull().default("ready"),
    sourceSetId: uuid("source_set_id"),
    questions: jsonb().notNull(),
    duplicateWarnings: jsonb("duplicate_warnings"),
    semanticDuplicateCheck: boolean("semantic_duplicate_check").notNull().default(false),
    generationStatus: text("generation_status").notNull().default("generating"),
    bankSectionId: text("bank_section_id"),
    createdAt: timestamp({ withTimezone: true }).defaultNow().notNull(),
    acceptedAt: timestamp({ withTimezone: true }),
  },
  (t) => [
    index("taxi_exam_sets_user_created_idx").on(t.userId, t.createdAt),
    index("taxi_exam_sets_user_status_idx").on(t.userId, t.status),
    index("taxi_exam_sets_user_bank_section_idx").on(t.userId, t.bankSectionId, t.createdAt),
  ],
)

export const taxiExamQuestionBank = pgTable(
  "taxi_exam_question_bank",
  {
    id: uuid().defaultRandom().primaryKey(),
    sectionId: text("section_id").notNull(),
    difficulty: text().notNull().default("normal"),
    questionId: text("question_id").notNull(),
    question: jsonb().notNull(),
    sourceSetId: uuid("source_set_id"),
    sourceQuestionId: text("source_question_id").notNull(),
    createdBy: text("created_by")
      .notNull()
      .references(() => user.id, { onDelete: "restrict" }),
    acceptedAt: timestamp("accepted_at", { withTimezone: true }).defaultNow().notNull(),
    reviewedAt: timestamp("reviewed_at", { withTimezone: true }),
    status: text().notNull().default("published"),
    stemKey: text("stem_key"),
    embedding: jsonb(),
  },
  (t) => [
    uniqueIndex("taxi_exam_question_bank_source_question_uq").on(t.sourceSetId, t.sourceQuestionId),
    uniqueIndex("taxi_exam_question_bank_stem_key_published_uq")
      .on(t.stemKey)
      .where(sql`${t.status} = 'published'`),
    index("taxi_exam_question_bank_section_status_idx").on(t.sectionId, t.status),
    index("taxi_exam_question_bank_section_status_accepted_idx").on(
      t.sectionId,
      t.status,
      t.acceptedAt,
    ),
    index("taxi_exam_question_bank_section_difficulty_status_idx").on(
      t.sectionId,
      t.difficulty,
      t.status,
    ),
    index("taxi_exam_question_bank_accepted_at_idx").on(t.acceptedAt),
  ],
)

export const taxiExamQuestionTail = pgTable(
  "taxi_exam_question_tail",
  {
    id: uuid().defaultRandom().primaryKey(),
    sectionId: text("section_id").notNull(),
    difficulty: text("difficulty").notNull(),
    questionId: text("question_id").notNull(),
    tail: text("tail").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex("taxi_exam_question_tail_question_uq").on(t.questionId),
    uniqueIndex("taxi_exam_question_tail_scope_uq").on(t.sectionId, t.difficulty, t.tail),
  ],
)

export const taxiExamQuestionHelp = pgTable(
  "taxi_exam_question_help",
  {
    id: uuid().defaultRandom().primaryKey(),
    setId: uuid("set_id")
      .notNull()
      .references(() => taxiExamSets.id, { onDelete: "cascade" }),
    questionId: text("question_id").notNull(),
    questionTranslation: jsonb("question_translation"),
    optionTranslations: jsonb("option_translations"),
    createdAt: timestamp({ withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [index("taxi_exam_question_help_set_question_idx").on(t.setId, t.questionId)],
)

export const taxiExamAttempts = pgTable(
  "taxi_exam_attempts",
  {
    id: uuid().defaultRandom().primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    setId: uuid("set_id")
      .notNull()
      .references(() => taxiExamSets.id, { onDelete: "cascade" }),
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
  },
  (t) => [
    index("taxi_exam_attempts_user_status_idx").on(t.userId, t.status),
    index("taxi_exam_attempts_set_id_idx").on(t.setId),
  ],
)

export const ykiTasks = pgTable(
  "yki_tasks",
  {
    id: uuid().defaultRandom().primaryKey(),
    level: text().notNull(),
    part: text().notNull(),
    taskType: text("task_type").notNull(),
    cefr: text().notNull(),
    topic: text().notNull(),
    title: text().notNull(),
    content: jsonb().notNull(),
    audioKeys: jsonb("audio_keys").$type<string[]>(),
    titleKey: text("title_key").notNull(),
    createdBy: text("created_by")
      .notNull()
      .references(() => user.id, { onDelete: "restrict" }),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    reviewedAt: timestamp("reviewed_at", { withTimezone: true }),
  },
  (t) => [
    uniqueIndex("yki_tasks_level_part_title_key_uq").on(t.level, t.part, t.titleKey),
    index("yki_tasks_level_part_task_type_idx").on(t.level, t.part, t.taskType),
  ],
)

export const ykiAttempts = pgTable(
  "yki_attempts",
  {
    id: uuid().defaultRandom().primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    examId: uuid("exam_id"),
    retakeOf: uuid("retake_of"),
    level: text().notNull(),
    part: text().notNull(),
    status: text().notNull().default("in_progress"),
    tasks: jsonb().notNull(),
    answers: jsonb().notNull(),
    result: jsonb(),
    startedAt: timestamp({ withTimezone: true }).defaultNow().notNull(),
    deadlineAt: timestamp({ withTimezone: true }),
    submittedAt: timestamp({ withTimezone: true }),
    updatedAt: timestamp({ withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    index("yki_attempts_user_started_idx").on(t.userId, t.startedAt),
    uniqueIndex("yki_attempts_exam_part_uq").on(t.examId, t.part),
  ],
)

export const ykiNews = pgTable("yki_news", {
  id: text().primaryKey(),
  content: jsonb().notNull(),
  changes: jsonb().notNull(),
  checkedAt: timestamp("checked_at", { withTimezone: true }).notNull(),
})

export const appSettingsRelations = relations(appSettings, ({ one }) => ({
  user: one(user, { fields: [appSettings.userId], references: [user.id] }),
}))

export const lecturesRelations = relations(lectures, ({ many, one }) => ({
  files: many(lectureFiles),
  audio: many(lectureAudio),
  tutorial: one(tutorials),
}))

export const lectureAudioRelations = relations(lectureAudio, ({ one }) => ({
  lecture: one(lectures, {
    fields: [lectureAudio.lectureId],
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

export const tutorialTranslationsRelations = relations(tutorialTranslations, ({ one }) => ({
  tutorial: one(tutorials, {
    fields: [tutorialTranslations.tutorialId],
    references: [tutorials.id],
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

export const jobs = pgTable(
  "jobs",
  {
    id: uuid().defaultRandom().primaryKey(),
    userId: text()
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    type: text().notNull(),
    status: text().notNull().default("queued"),
    label: text().notNull(),
    total: integer().notNull().default(0),
    result: jsonb(),
    error: text(),
    createdAt: timestamp({ withTimezone: true }).defaultNow().notNull(),
    startedAt: timestamp({ withTimezone: true }),
    finishedAt: timestamp({ withTimezone: true }),
  },
  (t) => [index("jobs_user_id_created_at_idx").on(t.userId, t.createdAt)],
)

export const roleLimits = pgTable(
  "role_limits",
  {
    id: uuid().defaultRandom().primaryKey(),
    role: text().notNull(),
    activity: text().notNull(),
    maxCount: integer().notNull(),
    window: text().notNull(),
    createdAt: timestamp({ withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp({ withTimezone: true })
      .defaultNow()
      .$onUpdate(() => new Date())
      .notNull(),
  },
  (t) => [uniqueIndex("role_limits_role_activity_idx").on(t.role, t.activity)],
)

export const userUsage = pgTable("user_usage", {
  id: uuid().defaultRandom().primaryKey(),
  userId: text()
    .notNull()
    .unique()
    .references(() => user.id, { onDelete: "cascade" }),
  lectureCount: integer().notNull().default(0),
  testCount: integer().notNull().default(0),
  taxiExamCount: integer().notNull().default(0),
  ykiExamCount: integer().notNull().default(0),
  ykiGradingCount: integer().notNull().default(0),
  chatCount: integer().notNull().default(0),
  reviewCount: integer().notNull().default(0),
  uploadCount: integer().notNull().default(0),
  lectureWindowStart: timestamp({ withTimezone: true }).defaultNow().notNull(),
  testWindowStart: timestamp({ withTimezone: true }).defaultNow().notNull(),
  taxiExamWindowStart: timestamp({ withTimezone: true }).defaultNow().notNull(),
  ykiExamWindowStart: timestamp({ withTimezone: true }).defaultNow().notNull(),
  ykiGradingWindowStart: timestamp({ withTimezone: true }).defaultNow().notNull(),
  chatWindowStart: timestamp({ withTimezone: true }).defaultNow().notNull(),
  reviewWindowStart: timestamp({ withTimezone: true }).defaultNow().notNull(),
  uploadWindowStart: timestamp({ withTimezone: true }).defaultNow().notNull(),
  createdAt: timestamp({ withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp({ withTimezone: true })
    .defaultNow()
    .$onUpdate(() => new Date())
    .notNull(),
})

export const userLimits = pgTable(
  "user_limits",
  {
    id: uuid().defaultRandom().primaryKey(),
    userId: text()
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    activity: text().notNull(),
    maxCount: integer(),
    window: text(),
    createdAt: timestamp({ withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp({ withTimezone: true })
      .defaultNow()
      .$onUpdate(() => new Date())
      .notNull(),
  },
  (t) => [uniqueIndex("user_limits_user_activity_idx").on(t.userId, t.activity)],
)

export const contentShares = pgTable(
  "content_shares",
  {
    id: uuid().defaultRandom().primaryKey(),
    lectureId: uuid().references(() => lectures.id, { onDelete: "cascade" }),
    testSessionId: uuid().references(() => testSessions.id, { onDelete: "cascade" }),
    taxiSetId: uuid().references(() => taxiExamSets.id, { onDelete: "cascade" }),
    fromUserId: text()
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    toUserId: text()
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    note: text(),
    status: text().notNull().default("pending"),
    copyId: uuid(),
    createdAt: timestamp({ withTimezone: true }).defaultNow().notNull(),
    respondedAt: timestamp({ withTimezone: true }),
    sharerSeenAt: timestamp({ withTimezone: true }),
  },
  (t) => [
    uniqueIndex("content_shares_to_lecture_uq").on(t.toUserId, t.lectureId),
    uniqueIndex("content_shares_to_test_uq").on(t.toUserId, t.testSessionId),
    uniqueIndex("content_shares_to_taxi_set_uq").on(t.toUserId, t.taxiSetId),
    index("content_shares_to_user_status_idx").on(t.toUserId, t.status),
    index("content_shares_from_user_created_idx").on(t.fromUserId, t.createdAt),
  ],
)
