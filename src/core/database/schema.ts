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
  // Two columns, because a block has three states and one column cannot say them.
  // `blockedAt` null means not blocked; set with `blockedUntil` null means indefinitely;
  // set with an instant means until then. Expiry is read lazily against now(), so
  // nothing sweeps this on a timer — the idle app still does no work.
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

/** Better Auth device-authorization: pairs an agent (MCP) with an admin's browser approval. */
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
    /**
     * Where this lecture's material comes from.
     *
     * "upload": the original path — the student's PDFs and images, extracted into
     * lecture_files.extractedText. "scenario": no files at all; the lesson is written by
     * the model from the situation below. The tutorial pipeline branches on this, which
     * is why it is on the lecture and not inferred from `files.length === 0` — an upload
     * lecture whose files were all deleted is not a scenario lecture.
     */
    source: text().notNull().default("upload"),
    /** A key from LECTURE_SCENARIOS, or "custom". Null for uploads. */
    scenario: text(),
    /** The student's own situation, required when `scenario` is "custom". */
    scenarioDescription: text(),
    /** How long the generated lesson should be, 1-3. Null for uploads. */
    scenarioPages: integer(),
    /**
     * How demanding the generated lesson should be: "normal" or "hard".
     *
     * Not scenario-only. An upload lecture's tutorial is generated too, so the same
     * choice steers how densely its source material is explained. Defaults to "normal",
     * which is what every existing lecture was written at.
     */
    difficulty: text().notNull().default("normal"),
    /**
     * Why the last tutorial generation failed, or null.
     *
     * The lecture row is committed by its own earlier request, so a failed generation used
     * to leave an entry that simply looked empty with nothing to say why. Kept here rather
     * than read back from the `jobs` row, which is not a durable answer: retention sweeps
     * finished rows after a few days, an admin can delete them, and nothing on the row
     * names the lecture anyway.
     *
     * Cleared when a run starts, so a success or a cancel leaves it null. A generation
     * killed by a restart also leaves it null — that outcome is recorded on the job, which
     * is the right place for "the process died".
     */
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

/**
 * Every S3 object holding this lecture's vocabulary audio, so it can be deleted with the
 * lecture.
 *
 * A ROW IS THE ONLY RECORD THAT THE OBJECT EXISTS. The bucket has no `s3:ListBucket`, so
 * the keys cannot be discovered by prefix at delete time, and they cannot be recomputed
 * either: the key hashes the voice, which differs per tier, changes whenever an admin
 * picks another TTS model, and would leave every earlier recording unreachable. So each
 * one is written down as it is made.
 *
 * `storageKey` is unique rather than (lectureId, text): the key already hashes the text
 * and the voice, so the same word asked for twice in one lecture lands on one row.
 */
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

/**
 * English translations of one lesson, kept out of `tutorials` so the Finnish stays the
 * single source of truth — the same split taxi-exam makes with `taxi_exam_question_help`.
 *
 * One row per tutorial holding every block's pair, because a model asked for a block's
 * English produces both renderings in the same breath; which one the student sees is a
 * view choice, not a second generation.
 */
export const tutorialTranslations = pgTable("tutorial_translations", {
  id: uuid().defaultRandom().primaryKey(),
  tutorialId: uuid("tutorial_id")
    .notNull()
    .references(() => tutorials.id, { onDelete: "cascade" })
    .unique(),
  /** SHA-256 of the lesson this was translated from. A mismatch means it is stale. */
  contentHash: text("content_hash").notNull(),
  /** `[{ source, logical, literal }]`, one entry per markdown block, in reading order. */
  blocks: jsonb().notNull(),
  model: text(),
  createdAt: timestamp({ withTimezone: true }).defaultNow().notNull(),
})

export const testSessions = pgTable(
  "test_sessions",
  {
    id: uuid().defaultRandom().primaryKey(),
    userId: text().notNull(),
    /**
     * The lecture this test was generated from, or null once that lecture is gone.
     *
     * Nullable with "set null" rather than cascading, because a finished test is the
     * student's own record and must outlive the material it came from. `name` already
     * embeds the lecture's name, so an orphaned test stays recognisable in a list.
     */
    lectureId: uuid().references(() => lectures.id, { onDelete: "set null" }),
    /**
     * What the student calls this test.
     *
     * Always begins with its lecture's name, with the student's own words appended, so a
     * test is recognisable in a list that spans lectures. Composed on the engine rather
     * than accepted whole, so the prefix cannot drift from the lecture it belongs to.
     */
    name: text().notNull(),
    difficulty: text().notNull().default("normal"),
    subtest: text().notNull(),
    /**
     * Which skills the student ticked, in SUBTESTS order.
     *
     * `subtest` stays the value every reader keys on — one skill, or "all" for a mix —
     * because evaluation, progress and audio warming all read it. This column exists for
     * the label alone: "all" cannot tell a two-skill test from a six-skill one, so a
     * reading-and-writing test would otherwise be shown as "All skills".
     *
     * Null on every row written before this column existed, which is why the label falls
     * back to `subtest`.
     */
    skills: jsonb().$type<string[]>(),
    status: text().notNull().default("pending"),
    /**
     * Admin-flagged: this test is a template every user may take.
     *
     * A template is never answered in place. `startSharedTest` copies it into a session of
     * the taker's own, because userAnswer/score/feedback live on these rows and are the
     * taker's private record — see templateId.
     */
    isDefault: boolean("is_default").notNull().default(false),
    /** The template this session was copied from. Null for a test the user generated. */
    templateId: uuid("template_id").references((): any => testSessions.id, {
      onDelete: "set null",
    }),
    startedAt: timestamp({ withTimezone: true }).defaultNow().notNull(),
    completedAt: timestamp({ withTimezone: true }),
    score: integer(),
  },
  (t) => [
    uniqueIndex("test_sessions_user_id_name_key").on(t.userId, t.name),
    // One copy of a given template per user: the taker reopens their own, never a second.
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
    /**
     * Which YKI skill this one question tests.
     *
     * Null on a single-skill test, where `testSessions.subtest` already says it. Only an
     * "all" test needs it, because there the session's own subtest is "all" and nothing
     * else would tell a writing prompt from a speaking one at evaluation time.
     */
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
    /**
     * The English readings of `feedback`, as `{ logical, literal }`.
     *
     * Cached so reopening a finished test does not pay for a translation already made. Null
     * until the student presses Translate on that review.
     */
    feedbackTranslation: jsonb(),
    /**
     * S3 key of the synthesised Finnish audio for a listening question's `passage`.
     *
     * Cached here rather than probed in S3 because this bucket's credentials have no
     * `s3:ListBucket`, so a HEAD or GET on a missing key answers 403 rather than 404 and
     * cannot distinguish "absent" from "forbidden". Null until the script is first played;
     * only listening questions ever have one.
     */
    audioKey: text(),
    /**
     * One Finnish line framing a listening question: what kind of recording it is and who
     * is speaking, read before pressing Play.
     *
     * Separate from `passage` because `passage` is what the voice says, verbatim. A
     * "Kuulutus:" header or an "Aino:" speaker label written into the passage gets spoken
     * aloud, which is why the framing needs a column of its own. Never contains the
     * answer — `withoutAnswerLeak` clears it if it does. Null on every question generated
     * before this existed, and on every skill but listening.
     */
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

/**
 * One row per Finnish word for the whole app, holding everything about the word itself:
 * the gloss and the two breakdowns. Those are facts about the language, not about a
 * learner, so the first person to add a word pays for the generation and everyone after
 * them gets it for nothing.
 *
 * `word` is stored normalised (trimmed, lower-cased) and is unique, which is what makes
 * the lookup work; Finnish vocabulary is lower-case anyway, so no second display column
 * is kept. One row per spelling, so a homograph (kuusi: six / spruce) is one entry and
 * the prompt covers both senses under `## Meaning`.
 *
 * A breakdown column per depth rather than one column plus a depth marker: user1 asking
 * for shallow and user2 for deep must not keep overwriting each other's, and holding
 * both means each depth is generated at most once for the whole app.
 */
export const vocabularyWords = pgTable("vocabulary_words", {
  id: uuid().defaultRandom().primaryKey(),
  word: text().notNull().unique(),
  /** The short English gloss, from the breakdown's `## Translation` section. */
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
    /**
     * The shared word this row points at. Nullable only so the migration that introduced
     * it could be additive; every row written since carries one.
     */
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
  // No column default: a model id here would outlive the llm_models row it names.
  // Defaults are resolved from the catalogue in modules/settings/service.ts.
  defaultModel: text().notNull(),
  // The generation pair (tests, taxi-exam questions). Nullable because existing rows
  // predate the split: null means "resolve from the catalogue" like a missing row does.
  generateProvider: text().notNull().default("openrouter"),
  generateModel: text(),
  /**
   * The translation pair, separate from the generation pair above so a lesson's English
   * can come from a different model than its questions do.
   *
   * The `translation` task in `core/llm/catalogue.ts` requires JSON-schema output and
   * nothing else. Nullable like `generateModel`, and for the same reason: null means
   * "resolve from the catalogue".
   */
  translateProvider: text().notNull().default("openrouter"),
  translateModel: text(),
  ttsProvider: text().notNull().default("openrouter"),
  ttsModel: text(),
  /**
   * Which voice a cloud TTS model speaks in, and the second voice a dialogue answers in.
   *
   * Provider-specific ids (Fish Audio uses a 32-character hex id from its public
   * library), so no column default would stay meaningful across models. Null means "let
   * the provider pick", which is what produced the complaint these exist to fix: Fish's
   * default is not a fixed native Finnish speaker.
   *
   * `ttsVoiceAlt` is used only where a passage has more than one speaker — a listening
   * dialogue alternates between the two so turn-taking is audible. With one voice set,
   * or on a single-speaker announcement, only `ttsVoice` is used.
   */
  ttsVoice: text(),
  ttsVoiceAlt: text(),
  /**
   * The speech-to-text pair, used by `modules/transcribe` for the browsers Apple will not
   * let recognise speech themselves (Chrome and Firefox on iOS).
   *
   * Two mechanisms, not one: `device` means the browser recognises the speech itself and
   * the cloud is only its fallback, `openrouter` means always transcribe in the cloud.
   * **`device` is the default and that is load-bearing** — it is the free path with live
   * text, and a row that defaulted to `openrouter` would send every browser that can
   * recognise speech to a paid model instead. Nullable model like `generateModel`: null
   * means "resolve from the catalogue".
   */
  sttProvider: text().notNull().default("device"),
  sttModel: text(),
  /**
   * How many days a finished `jobs` row is kept before cleanup removes it.
   *
   * App-wide rather than per-tier, so it is read from the admin row alone — the one place
   * this table already keeps a choice that is nobody's personal setting. Nullable because
   * existing rows predate it: null means "use the default", the same convention
   * `generateModel` follows above.
   */
  jobRetentionDays: integer(),
  /**
   * The largest single upload accepted, in megabytes.
   *
   * App-wide and read from the admin tier row, like `jobRetentionDays` above: it is
   * nobody's personal setting. Nullable for the same reason too — existing rows predate
   * it, and null means the default, `DEFAULT_MAX_UPLOAD_MB`.
   *
   * It bounds **memory, not budget**, which is why it applies to admins as well: the
   * extraction pipeline loads the whole object with `downloadBuffer` and `sharp` makes a
   * second copy of each page, so the ceiling in `core/limits/activities.ts` is what keeps
   * a small instance from being killed. A per-user override may raise it only to there.
   */
  maxUploadMb: integer(),
  /**
   * How much work the in-process job queue runs at once, per lane.
   *
   * App-wide and read from the admin tier row, like `maxUploadMb` above. All five are
   * nullable and null means "use the environment variable", which is what every deploy
   * ran on before these existed — so an untouched database behaves exactly as it did, and
   * clearing a field here hands the decision back to the Render variable rather than to a
   * number nobody chose.
   *
   * The three `job*Concurrency` values are applied to the live `PQueue` objects, at boot
   * and again the moment they are saved, so they need no restart. They bound **waiting**,
   * not spending: a generation still costs what it costs, and `role_limits` is what caps
   * how much of it anyone may do.
   *
   * `parserWorkers` and `ttsThreads` are different and the UI must say so: the parser pool
   * and the Piper voice are each built once and cached for the life of the process, so a
   * saved value is read at the next boot. `parserWorkers` is also the memory lever for the
   * whole instance — measured at ~440 MiB for one worker against ~705 MiB for two — which
   * is why it is worth an admin being able to see it at all.
   *
   * `voiceSlots` sides with the first group, not the second: it caps how many Piper
   * syntheses run at once (`core/tts/gate.ts`), and the gate asks on every call, so a
   * save takes effect without a restart. It exists because `/api/tts` and
   * `/api/tts/chat` answer a waiting caller rather than queueing a job, so the `voice`
   * lane never saw them — twenty people pressing play together started twenty syntheses
   * on one or two cores. It covers **all** synthesis, background jobs included, since
   * the processor is one machine; `jobVoiceConcurrency`'s effective limit is therefore
   * whichever of the two is lower.
   *
   * `sttSlots` is the same kind of thing for the bundled transcriber (`core/stt/gate.ts`):
   * `/api/transcribe` also answers a waiting caller rather than queueing a job, and a
   * second simultaneous decode was measured at +766 MB on a near-full-length recording, so
   * this is the memory lever for dictation in the way `parserWorkers` is for extraction.
   * Live like `voiceSlots`, and null means the built-in 2.
   */
  jobGenerateConcurrency: integer(),
  jobOcrConcurrency: integer(),
  jobVoiceConcurrency: integer(),
  parserWorkers: integer(),
  ttsThreads: integer(),
  voiceSlots: integer(),
  sttSlots: integer(),
  /**
   * Operational switches for testing, app-wide like `jobRetentionDays` above and
   * read from the admin tier row for the same reason — they are nobody's personal setting.
   *
   * Both are nullable because existing rows predate them, and in both cases null means
   * the safe default: rate limiting **on**, authentication bypass **off**. Reading a
   * missing value as the permissive one would mean an older row silently disabled a
   * protection.
   *
   * **Neither** is consulted unless `config.ts#testingControlsAvailable` is already true
   * (`NODE_ENV=test` and `TEST_USER_EMAIL` set), so neither column can by itself open an
   * engine or lift its spend ceiling. `runtime-flags.ts` applies that gate on every read,
   * not merely on write, so a value stored during a past test run stops counting the
   * moment the engine is started as something other than a test engine.
   */
  rateLimitEnabled: boolean(),
  authBypassEnabled: boolean(),
  /**
   * Whether the bundled Finnish transcriber may run at all, app-wide, read from the admin
   * tier row like `jobRetentionDays` above.
   *
   * Nullable, and **null means on** — the opposite default to the two switches above, and
   * for the opposite reason. Those relax a protection, so a missing value must read as the
   * strict one; this one only says whether a feature is offered, and every existing row
   * predates it on an engine where the feature was available. Reading null as off would
   * silently withdraw it from every deployment that already has the weights.
   *
   * Unlike `sttSlots`, which caps how many may run at once, this decides whether **any**
   * may: `core/stt/orukeet.ts` refuses before it loads the ~700 MB model, so off means the
   * weights stay on disk and are never read. Browser and cloud transcription are untouched.
   */
  sttServiceEnabled: boolean(),
  updatedAt: timestamp({ withTimezone: true }).defaultNow().notNull(),
})

/**
 * App-wide catalogue of selectable LLMs, replacing the hardcoded LLM_MODELS array.
 *
 * Capability is recorded twice on purpose. `declared*` is what OpenRouter lists in
 * supported_parameters — a claim. `probed*` is the verdict of a real call against the
 * model: "pass" | "fail" | "inconclusive", where a throttled or 5xx probe must record
 * "inconclusive", never "fail". Where a model may be used is derived from those
 * capabilities (catalogue.ts); `disabledFor` only lets an admin opt a model out.
 *
 * This is app config, unlike `app_settings`, which holds each user's own model choice.
 */
export const llmModels = pgTable("llm_models", {
  id: uuid().defaultRandom().primaryKey(),
  provider: text().notNull(),
  value: text().notNull().unique(),
  /**
   * Which kind of workload this model serves: chat/vision ("text-vision"),
   * text-to-speech ("audio-tts") or speech-to-text ("audio-stt").
   */
  application: text().notNull().default("text-vision"),
  label: text().notNull(),
  contextWindow: integer().notNull(),
  declaredToolCalling: boolean().default(false).notNull(),
  declaredStructuredOutputs: boolean().default(false).notNull(),
  declaredVision: boolean().default(false).notNull(),
  /**
   * Does this model think before it answers? Read from OpenRouter's `reasoning`
   * supported parameter.
   *
   * **Nullable, unlike its siblings, because null means "not read yet".** The other
   * declared columns default to `false`, which on a row declared before this column
   * existed would read as "this model does not think" — the same trap the seeded rows fell
   * into for `declaredToolCalling`. `declareUndeclaredModels` fills a null in at boot from
   * the free model list.
   */
  declaredReasoning: boolean(),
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
  /** Who made the model (OpenAI, NVIDIA…), taken from OpenRouter. `provider` is the API service. */
  vendor: text().notNull().default(""),
  /** Env var holding the API key. Must end in _API_KEY and be set; see catalogue.apiKeyFor. */
  apiKeyEnv: text().notNull().default("OPENROUTER_API_KEY"),
  /** Admin opt-out: tasks this model is capable of but must not be offered for. */
  disabledFor: text().array().notNull().default([]),
  /**
   * Locked against Pro and ordinary accounts: they see the model in every picker, dimmed,
   * and cannot choose it. The app still uses it wherever it picks a model itself.
   *
   * Default true, so a new model is closed to both until an admin opens it. Admins may
   * choose any model regardless.
   */
  proLocked: boolean().notNull().default(true),
  userLocked: boolean().notNull().default(true),
  taxiExamBaseline: text().notNull().default("unmeasured"),
  /** Fallback-chain position. Every query also sorts by `value` as a tiebreaker. */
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
    generationStatus: text("generation_status").notNull().default("generating"), // generating, complete, partial, failed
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
    sourceSetId: uuid("source_set_id"), // Nullable for direct-to-bank generation
    sourceQuestionId: text("source_question_id").notNull(),
    createdBy: text("created_by")
      .notNull()
      .references(() => user.id, { onDelete: "restrict" }),
    acceptedAt: timestamp("accepted_at", { withTimezone: true }).defaultNow().notNull(),
    reviewedAt: timestamp("reviewed_at", { withTimezone: true }), // Null until an admin clears the "needs review" tag
    status: text().notNull().default("published"),
    stemKey: text("stem_key"), // Normalized stem; the whole-bank duplicate guard keys on this
    // Left over from the embedding near-duplicate guard, which taxi_exam_question_tail
    // replaced. Nothing reads or writes it; kept so no migration drops stored vectors.
    embedding: jsonb(),
  },
  (t) => [
    uniqueIndex("taxi_exam_question_bank_source_question_uq").on(t.sourceSetId, t.sourceQuestionId),
    // Backstop for the whole-bank duplicate guard: one published question per stem.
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

/**
 * Dedupe index for the question bank: the normalized tail of every saved question's
 * stem, scoped to one section and difficulty.
 *
 * Its own table rather than a bank column, so the repeat check is one indexed lookup
 * instead of reading every question's JSON. The scope unique index is the guard itself:
 * two published questions in the same section and difficulty cannot share a tail, while
 * the same tail is allowed across difficulties.
 */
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
    /** `{ literal, logical }` for the question stem. */
    questionTranslation: jsonb("question_translation"),
    /** `[{ optionId, literal, logical }]`, one per answer. */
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

/**
 * Background work a user is waiting on.
 *
 * One row per demanding job — exam generation, test generation, lecture extraction,
 * speech synthesis — so that a job's life stops depending on the browser connection that
 * started it. Previously the connection *was* the job: `taxi-exam`'s stream aborted the
 * model call on socket close, and `tests` held its state in a process-local Map. This row
 * is what the notification tray reads, and what survives a navigation or a reload.
 *
 * **Deliberately no `progress` column.** A generation ticks once per question, and writing
 * each tick would be a database round trip per tick — enough to keep a serverless Postgres
 * from ever suspending. Live progress is held in memory by `core/jobs/queue.ts`. A restart
 * interrupts the job regardless, which is what makes a persisted count meaningless rather
 * than merely redundant.
 */
export const jobs = pgTable(
  "jobs",
  {
    id: uuid().defaultRandom().primaryKey(),
    userId: text()
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    /** "taxi-generate" | "test-generate" | "lecture-extract" | "tts-synthesize" | "tutorial-generate" */
    type: text().notNull(),
    /** queued | running | done | failed */
    status: text().notNull().default("queued"),
    /** Shown in the tray, e.g. "20 questions — Traffic rules". */
    label: text().notNull(),
    /** Progress denominator; 0 when the job has no countable steps. */
    total: integer().notNull().default(0),
    /** Whatever the caller needs to act on a finished job, e.g. `{ sessionId }`. */
    result: jsonb(),
    /** Set only on failure. "interrupted" marks a job orphaned by a restart. */
    error: text(),
    createdAt: timestamp({ withTimezone: true }).defaultNow().notNull(),
    startedAt: timestamp({ withTimezone: true }),
    finishedAt: timestamp({ withTimezone: true }),
  },
  (t) => [index("jobs_user_id_created_at_idx").on(t.userId, t.createdAt)],
)

/**
 * How much of one activity a role may do in one window.
 *
 * One row per (role, activity): a cap is a number plus the window it is counted over, so
 * two rows for the same pair would be two answers to one question. **No row means no
 * limit** — nothing is capped until an admin says so, and `admin` is never limited at
 * all, so a fresh database behaves exactly as it did before this table existed.
 */
export const roleLimits = pgTable(
  "role_limits",
  {
    id: uuid().defaultRandom().primaryKey(),
    /** "user" | "pro". An `admin` row is refused: an admin is never limited. */
    role: text().notNull(),
    /** "lecture" | "test" | "taxi-exam" — see core/limits/activities.ts. */
    activity: text().notNull(),
    /** How many are allowed in one window. 0 means the activity is switched off. */
    maxCount: integer().notNull(),
    /**
     * "hour" | "day" | "week" | "month" — how long one allowance lasts.
     *
     * It **tumbles**: the counter in `user_usage` goes back to zero once this long has
     * passed since its window opened. Not a calendar window either — nothing resets
     * everybody at midnight.
     */
    window: text().notNull(),
    createdAt: timestamp({ withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp({ withTimezone: true })
      .defaultNow()
      .$onUpdate(() => new Date())
      .notNull(),
  },
  (t) => [uniqueIndex("role_limits_role_activity_idx").on(t.role, t.activity)],
)

/**
 * One row per non-admin user: what they have used of each allowance, and since when.
 *
 * **A counter, not a log.** The row is updated in place rather than appended to, so a
 * person who has generated two hundred lessons still has exactly one row here. It
 * replaced `generation_usage`, which wrote a row per generation and counted them over a
 * trailing window — correct, but a table that grows for ever to answer a question a
 * single integer answers, and nothing ever deleted a row from it.
 *
 * **The window tumbles; it does not roll.** Each activity carries the instant its current
 * window opened, and the counter is reset to zero the first time anything reads or writes
 * it after `WINDOW_MS` has passed. So a daily allowance is whole again a day after it
 * opened, which is what a learner expects of "5 a day" — not the gradual drip a trailing
 * window gives. It is **not** a calendar window: nothing resets everybody at midnight.
 * The reset is **lazy**, so nothing sweeps this table on a timer, which is what keeps an
 * idle app costing nothing.
 *
 * Three windows rather than one, because `role_limits` keeps a window per activity and
 * an admin may set them apart — a single shared instant would reset a weekly cap on the
 * day a daily one rolled over.
 *
 * **No row means nothing used yet**, which is the same as a row of zeroes, so a user who
 * has never generated anything is not a special case. `ensureUsageRow` creates it on
 * first sight — reading their own limits is enough, and that happens when they sign in —
 * and `0005_backfill_user_usage.sql` gave every account that already existed one. It
 * cascades away with the account, so deleting a user takes their usage too.
 *
 * An admin has no row and is never given one: nothing caps them, so a counter nothing
 * reads would be noise.
 */
export const userUsage = pgTable("user_usage", {
  id: uuid().defaultRandom().primaryKey(),
  userId: text()
    .notNull()
    .unique()
    .references(() => user.id, { onDelete: "cascade" }),
  lectureCount: integer().notNull().default(0),
  testCount: integer().notNull().default(0),
  taxiExamCount: integer().notNull().default(0),
  /** When each activity's current window opened. Its counter resets once it has elapsed. */
  lectureWindowStart: timestamp({ withTimezone: true }).defaultNow().notNull(),
  testWindowStart: timestamp({ withTimezone: true }).defaultNow().notNull(),
  taxiExamWindowStart: timestamp({ withTimezone: true }).defaultNow().notNull(),
  createdAt: timestamp({ withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp({ withTimezone: true })
    .defaultNow()
    .$onUpdate(() => new Date())
    .notNull(),
})

/**
 * One user's own cap, which overrides whatever their role allows.
 *
 * A table of its own rather than a nullable `userId` on `role_limits`, so nothing that
 * already works is touched: the role rows keep their unique (role, activity) index and
 * the panel that writes them is unchanged.
 *
 * **Three states, and all three are needed**, which is why this cannot reuse the role
 * table's "null deletes the row" convention:
 *
 * - **No row** — inherit the role's cap. The default for everybody.
 * - **A row with null `maxCount`** — unlimited, *even though* the role is capped. There is
 *   no way to say that by deleting a row.
 * - **A row with a number** — this user's own cap, in place of the role's.
 *
 * `window` is nullable because not every cap is a rate: `upload-mb` is a size in
 * megabytes and has no window, while the three counted activities always carry one.
 * `validation.ts` is what refuses the wrong pairing.
 */
export const userLimits = pgTable(
  "user_limits",
  {
    id: uuid().defaultRandom().primaryKey(),
    userId: text()
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    /** "lecture" | "test" | "taxi-exam" | "upload-mb" — core/limits/activities.ts. */
    activity: text().notNull(),
    /** The cap. Null means unlimited; a missing row means inherit. 0 switches it off. */
    maxCount: integer(),
    /** "hour" | "day" | "week" | "month", or null for a size rather than a rate. */
    window: text(),
    createdAt: timestamp({ withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp({ withTimezone: true })
      .defaultNow()
      .$onUpdate(() => new Date())
      .notNull(),
  },
  (t) => [uniqueIndex("user_limits_user_activity_idx").on(t.userId, t.activity)],
)

/**
 * One person handing one piece of their own content to one other person.
 *
 * Distinct from `isDefault`, which is an admin publishing to everybody. This is a private
 * offer that the recipient must accept before anything reaches them, and the sharer is
 * told what they decided — so both notification lists are read off these rows and there is
 * no separate notifications table to drift out of step with them.
 *
 * **Three nullable content columns, not one polymorphic id.** Each carries a cascading FK,
 * so deleting the lecture, test or set takes its shares with it; a single `contentId`
 * column could not be constrained and would dangle. Which one is set *is* the kind, read
 * back by `shareKind` — a `kind` column beside them would be the same fact twice.
 *
 * The unique index per (toUserId, column) stops the same thing being offered twice to the
 * same person. Postgres counts NULLs as distinct, so a lecture share places no constraint
 * on the test columns.
 */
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
    /** The sharer's own words, shown in the recipient's notification. */
    note: text(),
    /** pending | accepted | declined */
    status: text().notNull().default("pending"),
    /**
     * The recipient's own copy, once they accept a test or a taxi set.
     *
     * Null for a lecture, where accepting grants access to the original instead of copying
     * it — a lecture owns uploaded files in S3 and duplicating those is not sharing. Also
     * null while the share is pending. No FK: a recipient deleting their copy is not a
     * reason to lose the record that they were given it.
     */
    copyId: uuid(),
    createdAt: timestamp({ withTimezone: true }).defaultNow().notNull(),
    /** When the recipient accepted or declined. Null while pending. */
    respondedAt: timestamp({ withTimezone: true }),
    /** When the sharer read the answer. Null means their notification is still unread. */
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
