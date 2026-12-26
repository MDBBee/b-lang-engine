<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/banner-dark.svg">
  <source media="(prefers-color-scheme: light)" srcset="docs/banner-light.svg">
  <img src="docs/banner-dark.svg" alt="b-lang-engine" width="100%">
</picture>

# `b-lang-engine`

**The inference, identity and orchestration tier for a Finnish-language learning platform.**

Express 5 · TypeScript · Drizzle · Postgres · an in-process job queue that outlives the browser.

<br/>

![Node](https://img.shields.io/badge/node-26_LTS-1B3A2F?style=for-the-badge&logo=nodedotjs&logoColor=8FD4A8&labelColor=0B1F16)
![TypeScript](https://img.shields.io/badge/typescript-7.0-14304F?style=for-the-badge&logo=typescript&logoColor=79B8E8&labelColor=081624)
![Express](https://img.shields.io/badge/express-5.3-3A2456?style=for-the-badge&logo=express&logoColor=C4A5E8&labelColor=1C0F2B)
![Postgres](https://img.shields.io/badge/postgres-drizzle_orm-0E3B4A?style=for-the-badge&logo=postgresql&logoColor=7FC4DB&labelColor=05212B)

![Unit tests](https://img.shields.io/badge/unit_tests-164-1B3A2F?style=flat-square&labelColor=0B1F16)
![Tables](https://img.shields.io/badge/schema-31_tables-0E3B4A?style=flat-square&labelColor=05212B)
![Modules](https://img.shields.io/badge/modules-16-3A2456?style=flat-square&labelColor=1C0F2B)
![Surface](https://img.shields.io/badge/~22.9k-lines_TS-4A3410?style=flat-square&labelColor=241904)
![Replicas](https://img.shields.io/badge/replicas-exactly_1-6B1D1D?style=flat-square&labelColor=2B0808)

</div>

---

## What this is

A single Express 5 service that owns everything the browser is not allowed to: the database,
identity, object storage, file extraction, and **every** call to a language or speech model.
The companion Next.js app holds no database and no provider credentials — it is a client of
this API and nothing more.

Two product surfaces sit on top:

| Surface | Pipeline |
|---|---|
| **Lectures** | upload PDFs and images → OCR and vision captioning → tutorial generation → test generation → spaced-repetition vocabulary |
| **Taxi exam** | generate Finnish taxi-driver exam questions, grounded in a curated Finnish legal corpus rather than model memory |

> [!IMPORTANT]
> This service is **stateful by design**. The job queue, live progress and SSE fan-out all
> live in process memory. It runs as **exactly one replica**. See
> [Operational contract](#operational-contract) before you provision anything.

---

## Architecture

```mermaid
flowchart LR
    subgraph EDGE["edge"]
        V["Next.js view<br/>cross-origin, cookie-bearing"]
        M["MCP server<br/>stdio · device-code auth"]
    end

    subgraph APP["b-lang-engine · one process"]
        direction TB
        H["app.ts<br/>CORS · security headers<br/>cross-site write guard"]
        A["Better Auth<br/>/api/auth/*splat"]
        R["16 feature modules<br/>routes → service → validation"]
        Q["core/jobs/queue.ts<br/>lanes: generate · ocr · voice"]
        E["error-handler.ts<br/>the only place a throw becomes JSON"]
        H --> A
        H --> R
        R --> Q
        R --> E
    end

    subgraph DATA["state"]
        D["Postgres · 27 tables<br/>Drizzle + Neon serverless driver"]
        S["S3<br/>uploads · cached audio"]
    end

    subgraph PROV["providers"]
        O["OpenRouter<br/>all inference"]
        P["Piper / sherpa-onnx<br/>local Finnish TTS"]
        X["Resend · transactional mail"]
    end

    V --> H
    M --> H
    R --> D
    R --> S
    Q --> O
    Q --> P
    A --> X

    classDef edge fill:#1C0F2B,stroke:#8B5CF6,stroke-width:2px,color:#DDD2F5
    classDef app fill:#081624,stroke:#38BDF8,stroke-width:2px,color:#CDE8FA
    classDef data fill:#05212B,stroke:#22D3EE,stroke-width:2px,color:#C6ECF5
    classDef prov fill:#241904,stroke:#F59E0B,stroke-width:2px,color:#F8E3BC

    class V,M edge
    class H,A,R,Q,E app
    class D,S data
    class O,P,X prov
```

`src/core/` is shared infrastructure. `src/modules/<feature>/` is one feature each, and most
are three files: `routes.ts` (router, guard, Zod parse), `service.ts` (Drizzle queries and
business logic), `validation.ts` (schemas). **Two features are exceptions.** `taxi-exam` is
layered further into controllers, services, validators and routes. `tests` was one 1320-line
`service.ts` until 2026-12-07 and is now six files — `errors.ts` holding `TestError` as the
leaf, then `generation`, `review`, `sessions`, `sharing` and `completion`, each `*.service.ts`.
`routes.ts` imports from each directly; there is no barrel file, on purpose.

`src/app.ts` builds the app; `src/server.ts` only listens. That split is deliberate — the app
stays importable without binding a port.

---

## The invariants

These are the load-bearing decisions. Breaking one does not fail loudly; it fails quietly and
expensively.

<table>
<tr><td width="32"><b>1</b></td><td><b>Routes throw. They never catch.</b></td></tr>
<tr><td></td><td>

Express 5 forwards a rejected async handler to the terminal middleware by itself, so a handler
declares no `next` and no `try`. `core/http/error-handler.ts` is the **single** place a thrown
error becomes `{ error, code }`. A service raises an error carrying `status` and `code`, and
that is the whole of error handling. A 5xx is logged in full and answered with one generic
line, because provider and driver messages carry bucket names and connection strings.

The exceptions are the streaming routes, and they are deliberate: a handler that owns an open
SSE response must not let the central handler call `res.end()` before the service writes its
own `error` frame. A late write does not throw — it returns `false` and reports
`ERR_STREAM_WRITE_AFTER_END` to a callback nobody reads. The failure mode is silent
truncation, not a crash.

</td></tr>

<tr><td><b>2</b></td><td><b>No broker, because there is no hardware split.</b></td></tr>
<tr><td></td><td>

An external queue earns its keep when the worker runs on different hardware from the API. It
does not here, so there is none. Enqueueing is a function call. **Nothing polls** — no timer,
no database sweep on a schedule — so an idle deployment does no work at all, which is the
point when the database bills for staying awake. Retention cleanup runs at boot and at most
once a day *behind a job that was just queued*.

</td></tr>

<tr><td><b>3</b></td><td><b>Lanes are sized by what the work waits on, not by job count.</b></td></tr>
<tr><td></td><td>

`generate` is `JOB_CONCURRENCY` wide (default 12) — that work waits on OpenRouter, so the
ceiling is memory and the provider's rate limit, not cores. `ocr` is 3 and `voice` is 2;
both are CPU-bound.

</td></tr>

<tr><td><b>4</b></td><td><b>Boot recovery never retries.</b></td></tr>
<tr><td></td><td>

`recoverInterruptedJobs()` runs once at startup and marks every `queued` and `running` row
`failed: "interrupted"`. The work only ever existed as a function in the previous process, so
it cannot be resumed — and re-running a generation that was most of the way through would pay
the provider twice and risk duplicate writes.

</td></tr>

<tr><td><b>5</b></td><td><b>Live progress never touches the database.</b></td></tr>
<tr><td></td><td>

The `jobs` table has **no `progress` column**. A 20-question run ticks 20 times; persisting
each tick would be 20 round trips for a number a restart invalidates anyway. The SSE endpoint
emits two event kinds for this reason — `jobs` (the whole list, costs a query, sent on a
status change) and `progress` (numbers only, costs nothing, sent on every tick).

</td></tr>

<tr><td><b>6</b></td><td><b>Speech stays off the event loop.</b></td></tr>
<tr><td></td><td>

Piper synthesis runs through `generateAsync`, never `generate`. Measured on a 12-core machine
at `TTS_THREADS=2`: the synchronous call stalls the loop for **6931 ms**; the async one does
the same work with a **53 ms** worst-case stall. Results are content-addressed into S3 under
`sha256(voiceVersion|text)` and de-duplicated in flight, so a replay is free — measured
3084 ms to synthesise, 62 ms on the cache hit.

</td></tr>

<tr><td><b>7</b></td><td><b>A permission, not a handover.</b></td></tr>
<tr><td></td><td>

Private content sharing is one table and no notifications table — both notification lists are
derived from the share rows. Only an `accepted` row grants anything, and `shares/access.ts` is
the single place that says so. Revoking hides; it never deletes, because that same row is the
key to the recipient's answers. The gate is applied at **all ten** session-scoped entry points,
not just the list, so a revoked share makes a stale tab's submit fail rather than merely
hiding a card.

</td></tr>

<tr><td><b>8</b></td><td><b>Rows that an admin owns are read from memory, and cleared on write.</b></td></tr>
<tr><td></td><td>

Two tables are read on paths that run constantly and written only when an admin changes
something: `app_settings` (`core/settings-cache.ts`) and `llm_models`
(`core/llm/catalogue.ts`). Both keep their rows in memory for **one hour**, and **every writer
clears the cache**, so a saved change is visible on the next request rather than after a delay.
The hour is a backstop for a write this process never saw — `db:studio`, `db:seed`, a script —
not the mechanism.

`core/runtime-flags.ts` did this first, for the two testing switches that live as columns on
the admin `app_settings` row. It keeps its own **5-second** window rather than an hour,
because those two are consulted on every single request and a second engine instance must
pick up a change in seconds; the rows cached here are read per page, not per request.

Measured: one settings read costs **650ms cold and 0ms warm**, and 50 reads of an
absent settings row cost **0ms** against 194ms for the first. That is the point — the queue
design exists to let an idle app leave Postgres asleep, and a settings read on every chat,
generation and synthesis undid it.

Two rules make it safe, and both are load-bearing. **Absence is cached as its own state**: the
admin row existing with `defaultModel: ""` is not the same as no row, and retention and the
upload cap can both create it. **A read that began before a write never stores its rows**, which
a generation counter enforces — with an hour-long window, that one entry would outlive the
change it missed, and a saved setting would look silently ignored.

It assumes **one engine instance**, as the rate limiter's `windows` map and the in-process queue
already do. With a second, an outside edit reaches it up to an hour late.

Rows are shared, not copied: nothing mutates one today, so a caller that wants to sort or edit
one must copy it first. `scripts/tmp-read-caches.ts` proves all of this against a real
database — neither typecheck nor the unit tests touch a cache, so a green test run says nothing
about it.

</td></tr>
<tr><td width="32"><b>9</b></td><td><b>A vocabulary word belongs to the app, not to the learner who added it.</b></td></tr>
<tr><td></td><td>

`vocabulary_words` holds one row per normalised spelling for the whole app — the gloss and both
breakdowns — and `vocabulary` is the learner's own row pointing at it, carrying the folder, the
saved context note and the SM-2 schedule. The first person to add a word pays for the
generation; everyone after them is answered from the row, free and instantly. Each learner still
sees only the words they added, because the list is their own rows.

**What this forbids:** a per-user write to anything on the shared row. `updateVocabulary` takes
the folder and nothing else, and `updateVocabularySchema` is narrowed to match, because a spelling
or gloss edit would rewrite every other learner's reference. Deleting removes the learner's row
only; the shared word stays for everyone else who has it. `generateVocabularyBreakdown` takes the
**word alone** — the learner's context note and translation guess used to be passed in as hints,
and under a shared row that puts one person's note into everybody's reference.

**Breakdowns are per depth, not per row:** `shallow_breakdown` and `deep_breakdown` both live on
the shared word, so shallow and deep are each generated at most once for the whole app and the two
cannot overwrite each other. `vocabulary.breakdownDepth` is only which of them *this* learner
reads, and the route serves an existing breakdown without calling a model at all. `force` on
`POST /:id/breakdown` is the one path that replaces a stored breakdown, for when the prompt in
`breakdown.ts` has improved on the version a word was written under — it changes what every user
with that word reads, which is why it is an explicit flag and not what the depth buttons send.

One row per spelling, so a homograph (kuusi: six / spruce) is a single entry and the prompt covers
both senses under `## Meaning`. `vocabulary.word` and `.translation` still exist and are still
written on insert because they are `NOT NULL`, and `.breakdown` is nullable and no longer written
at all; **nothing reads any of the three** — every read goes through the join — and they are there
only until the migration that drops them. `.breakdownDepth` is not one of them: it is still read,
as which of the two shared breakdowns this learner sees.

</td></tr>
</table>

---

## Subsystems

**Identity.** Better Auth, mounted at `/api/auth/*splat`, with email + password and mandatory
verification. Sessions are HttpOnly cookies. Guards are `requireAuth` / `requireAdmin`, in
that order, since the latter reads the role off the authenticated user. One deliberate
bearer-token path exists for the MCP server: a device-code flow, admin-gated end to end,
approved at an engine-hosted `/device` page. OAuth providers register only when both halves of
their env pair are present, and the `redirect_uri` is built from `ENGINE_PUBLIC_URL` — the
auth handler lives on *this* service, so a callback aimed at the frontend lands on a 404 with
the provider's `code` in the query string.

**Inference.** Everything goes to OpenRouter through the OpenAI SDK. Use `LLMClientFactory`,
not the raw constructor: it caches clients by API key and wraps calls in a retry that honours
`Retry-After`, backs off harder on 429, and fails fast with `QUOTA_EXCEEDED` when the provider
reports an exhausted daily allowance rather than a transient limit. The model catalogue is a
**database table**, not a hardcoded array — capabilities are *declared* from the provider's
listing, then *probed* with real inference before a model becomes eligible for a task.

> [!WARNING]
> A verified model can go stale. Eligibility is derived from a past probe, so the catalogue
> will happily offer a model the provider has since withdrawn. When a whole generation fails,
> check the model before the code.

**Grounded generation.** The taxi-exam corpus is a curated set of Finnish statutes and
regulations, retrieved by section-specific keyword search and cited per question. The sourcing
rules distinguish *law* from *regulation* from *supporting, not law*, and gate which documents
may back a question at all. The production image copies the corpus explicitly — adding a
source means editing the `Dockerfile` too, or it is simply absent at runtime.

**Extraction.** One convergence point: S3 download → one `core/extract/liteparse.ts` call per
file, then vision captioning. LiteParse with the OCRia-nano-1 model does the OCR, the layout
and the tables together, in worker processes; an image stores `page.text` (a two-column
vocabulary page stays aligned) and a PDF stores `page.markdown` (a multi-column page reflows
instead of splicing). Status transitions are written at each stage.

**The parser gets the uploaded bytes, never a re-encode** — converting to PNG first costs
1108 → 1018 characters on a phone photo and 1494 → 1433 on a webp, while a PNG input is
unaffected either way. All three accepted formats parse natively, webp included. `sharp`
still runs for `describeImage`, which needs a `data:image/png` URL.

It replaced `unpdf` + `tesseract.js`, because two of the three defects measured were parsing
defects and no OCR engine change alone would have touched them: a scanned PDF yielded **0**
characters and failed generation with `TUTORIAL_NO_CONTENT`, and `kokeet_697114.pdf` rendered
`Antopäivä:`, `Voimaantulopäivä:` and `Voimassa:` with **empty values**. Both are fixed;
`scripts/tmp-liteparse-bench.ts` re-measures either claim. Both old modules, their two
dependencies and `OCR_LANG_PATH` were removed on 2026-12-08, once the replacement was
verified.

**`LITEPARSE_POOL_SIZE` is the memory lever and defaults to 1.** Three uploads arriving
together peak at **439 MiB** with one worker and **705 MiB** with two, for 25.5s against
18.2s. The engine itself idles at **117 MiB**, so the whole app lands near **500 MiB with
one worker and ~790 MiB with two** — meaning a 512 MB instance does not reliably fit even
one, and only a larger instance fixes that. The job queue runs inside this process, so an
instance killed for memory loses sign-in with it, and a file whose extraction failed is
permanently dead, as there is no re-extract endpoint.

**The model must be in the image.** `tesseract.js` used to fetch its own model from a CDN,
so extraction worked anywhere; nothing downloads anything now. An engine not built from
this `Dockerfile` fails every upload with `OCR_MODEL_MISSING`.

An empty `LITEPARSE_MODEL_DIR` is worse than an unset one - the parser searches `""` rather
than its default, so no model is found - and Compose's `env_file` overrides the image's own
`ENV`, so `liteparse.ts` deletes the variable when it is empty and `.env.example` keeps it
commented out rather than blank.

`captionableImages` bounds what gets a paid vision call — the old loop captioned every
embedded raster, and `kokeet_697114.pdf` carries the same masthead on 7 pages, so that was
7 calls where 1 will do. Parsing is slower than reading a text layer (4-6s against 0.3s for a
6-9 page PDF) and runs in the `ocr` lane; worst-case event-loop lag over eight files fell
from 198ms to 19ms. In the built container, sustained parsing peaks at **558 MiB** and 337%
CPU for the whole process tree, and a 15-page PDF takes 13-19s against 6.5s on the host.

**Speech.** Finnish audio is synthesised locally by Piper via `sherpa-onnx-node` **1.x** — do
not bump the major, as v2 dropped the built-in espeak-ng frontend. Cloud voices are available
through OpenRouter; a dialogue is split on its speaker labels and read by two voices, mapped by
order of first appearance so a speaker keeps its voice. There is no silent fallback: a cloud
failure raises a 502 naming the provider's own reason.

---

## Roles

Three, a ladder: `user`, `pro`, `admin`, declared once in `core/auth/roles.ts` and enforced by
`users/validation.ts`. `requireAdmin` guards everything administrative.

What `pro` adds over `user`: **a larger allowance** if an admin sets one (see
[Role limits](#role-limits)), and **its own model lock**, below.

**One default per account type.** `app_settings.userId` is free text, so the tier rows
`__user_tier__` and `__pro_tier__` sit beside `__admin_tier__` and needed **no migration**
(`tier-defaults.ts#tierRowId`, and `tierRowId("admin") === ADMIN_TIER_ID` is pinned by a test).
`getUserSettings` resolves each category down one chain:

    own row  ->  that account type's tier row  ->  __admin_tier__  ->  catalogue default

- **Every step is checked with the account's own role.** Until 2026-12-26 it was not:
  `appSelection()` validated with `"admin"`, so a user or pro **inherited and ran** a model
  locked against them. It did not fall back, and `selection.test.ts` pinned that as intended in
  a test named *"gives everyone the admin's selection, locked or not"*. That file now pins the
  fix. `pickDefault` in `tier-defaults.ts` is the pure core and carries a payload, so TTS voices
  travel with whichever row wins rather than being mixed from two.
- **The fallbacks were role-blind as well.** `catalogueDefault` and `defaultTtsModel` returned
  the first eligible row, which could itself be locked; both take a `role` now. Chat only looked
  right before because the first text-vision model happened to be unlocked.
- A non-admin's pair equal to what they would inherit is stored as **no choice** (null, or `""`
  for `defaultModel`, which is NOT NULL). The comparison is against the **resolved, tier-aware**
  value, so the client must send what the account actually sees.
- The app's **local chat provider is not inherited**: it runs on the admin's own machine.
- The old `__public_tier__` row and `/api/settings/placement` are gone; the row may still exist
  in a database, but nothing reads it.

**Stamping a tier default.** `PATCH /api/settings` takes an optional `tiers`
(`{ chat?: ["user"|"pro"], generate?, translate?, tts?, stt? }`), which writes the model in that
same request — the admin's own displayed model — into each listed account type's row.

- Non-admins are refused with **403 `TIER_ADMIN_ONLY`**, since the route is open to every
  signed-in user.
- A category whose model is **locked for a listed type is skipped, not refused**: one locked
  model must not fail the whole save.
- A stamp writes only the categories it names, so stamping TTS leaves that row's chat default
  alone (`onConflictDoUpdate` sets the patch, never the whole row).
- `GET /api/settings/chatbot-options` reports `unlockedFor` on every model option, and
  `tierDefaults` (each type's **resolved** selection) **for admins only** — that is what draws
  the per-account icons beside a model in the picker.

**Locked models.** `llm_models.proLocked` and `userLocked`, both **true by default**, so a new
model is closed to both account types until an admin opens it. `catalogue.ts#offeredTo` is the
single rule; an admin may choose anything. A lock governs who may **choose** a model: a locked
one stays eligible, still serves **the admin's own selection**, and is still sent by
`GET /api/settings/chatbot-options` with `locked: true` so pickers can show it dimmed. It no
longer serves another account type's fallback. Saving one is refused with 403 `MODEL_LOCKED`.
Admins set both in **Locked models**, beside the app's-models button in Model Selection.

---

## Role limits

How much of one activity a role may do in one window. Admin-only to set
(`/api/role-limits`), and governed by two rules worth stating because they are what make the
feature safe to ship:

- **No row means no limit.** Nothing is capped until an admin sets a cap, so a fresh database
  behaves exactly as it did before the table existed. `maxCount: null` clears a cap, which is
  how "unlimited" is stored — a very large number would leave the panel unable to tell a
  generous cap from no cap at all.
- **A role is saved as a whole row.** `PUT /api/role-limits` takes
  `{ role, window, limits: { lecture, test, "taxi-exam" } }` and writes all three in one
  transaction, because the panel offers three numbers, one window and one button — the three
  caps are read as one sentence, and a half-saved row is not a state it can show. The table
  still keeps a window per activity, and `setRoleLimit` still writes one; only the UI
  declines to offer three windows where one reads better.
- **An admin is never limited**, and is never charged a usage row either. The one
  exception is the upload size cap below, which bounds memory rather than budget.
- **One person can be given their own caps**, in `user_limits`, which override their
  role's. A table of its own rather than a nullable `userId` on `role_limits`, so the role
  rows keep their unique `(role, activity)` index and the panel that writes them is
  untouched. It needs **three** states, which is why it cannot reuse the role table's
  "null deletes the row" convention:

  | State | Stored as | Means |
  | --- | --- | --- |
  | Inherit | no row | follow the role's cap — the default for everybody |
  | Unlimited | a row with `maxCount: null` | uncapped **even though** the role is capped |
  | Own cap | a row with a number | this number in place of the role's |

  `limitFor` reads the user's row first and falls back to the role's. An admin opens one
  person's caps from the users table; `GET /api/role-limits/users/:id` is loaded on expand
  rather than folded into the user list, which is read on every admin visit.

Three activities, each charged at the point the work **succeeded**, so a run that failed on the
provider costs nobody their allowance:

| Activity | Charged where | Refused where |
| --- | --- | --- |
| `lecture` | `tutorials/service.ts`, after `driveTutorialRun` returns | inside the service, **after** the rejoin-a-live-run branch |
| `test` | `tests/generation.service.ts#generateTest`, before it returns | `enforceRoleLimit("test")` on both generate routes |
| `taxi-exam` | `attempt.controller.ts#startBankExam`, after the exam is built | `enforceRoleLimit("taxi-exam")` on `POST /bank/exams` |

Taxi **generation** is deliberately not here: it stays `requireAdmin`, because
`saveGeneratedQuestionsToBank` writes `status: "published"` and `createBankExam` draws any
published row without consulting `reviewed_at` — so opening it would put unreviewed questions
into every learner's exam. A learner's taxi activity is *starting* an exam, which is what the
cap counts.

> [!NOTE]
> The lecture check sits inside the service rather than in middleware for one reason: route
> middleware would also refuse a student **rejoining their own in-flight generation**, which is
> the same generation, already paid for. It still runs before anything is written to the
> response — a 429 thrown after headers are sent would truncate the stream instead of
> reporting the refusal.

### The upload size cap

A fourth cap, and the odd one out: **a size, not a rate**. `app_settings.maxUploadMb`
(default 50, read from the `__admin_tier__` row as `jobRetentionDays` is) is the largest
single file anyone may upload, bounded by `MAX_UPLOAD_MB_CEILING` (200). A person may be
given their own figure through `user_limits` under the activity `upload-mb`, which carries
no window.

**It applies to admins too.** `extractFileContent` pulls the whole object through
`downloadBuffer` and `sharp` makes a second copy of each page it converts, so this bounds
what the instance can hold in memory rather than what an account may spend — exempting
anybody would only exempt them from a crash. That is also why the ceiling exists: an admin
typing 5000 would be configuring an out-of-memory kill, not a preference.

`assertUploadWithinCap` is checked in `POST /lectures/:id/files/sign` **before**
`createFileRecord`, and that order is load-bearing: a refusal that left a `pending` file
behind would disable that lecture's Generate button for good, since `canGenerateTutorial`
requires every file to have finished extracting. Checking at signing time is enough — the
size is bound into the presigned URL, so S3 refuses a body of any other length.

### Seeing your own allowance

`GET /api/role-limits/mine` is `requireAuth` **alone**, on a router registered before the
admin one, and it answers with every cap that applies to the caller plus their upload
figure. Without it a learner could not see an allowance until it refused them. The view
keeps it in a module-level store (`lib/my-limits.ts`), shows it in Settings for every role,
and raises a dismissable card when fewer than two of anything are left.

### How usage is counted

**`user_usage`: one row per non-admin user, updated in place.** Three counters
(`lectureCount`, `testCount`, `taxiExamCount`) and three window-start instants, so a
person who has generated two hundred lessons still has exactly one row. An admin has no
row and is never given one.

- **The row is created on first sight**, by `ensureUsageRow`, which `myLimits` calls — and
  `GET /api/role-limits/mine` is read when the user signs in, so coming back is what
  brings a row into being for an account that predates the table. It cascades away with
  the account.
- **The window tumbles; it does not roll.** Each counter carries the instant its window
  opened and is zeroed by the first read or write after `WINDOW_MS` has passed. So "5 a
  day" is whole again a day later — what a learner expects — rather than dripping back an
  hour at a time. It is **not** a calendar window: nothing resets everybody at midnight,
  and the instant is per user and per activity.
- **The reset is lazy. Nothing sweeps this table on a timer**, which is what keeps an idle
  app costing nothing, the same invariant the job queue is built on.
- **Three window instants, not one**, because `role_limits` keeps a window per activity and
  an admin may set them apart; one shared instant would zero a weekly cap on the day a
  daily one rolled over.
- **The increment is `count + 1` in SQL**, not a read-then-write, so two runs finishing at
  the same instant cannot both read 2 and both store 3.
- **Usage is recorded whether or not a cap exists**, so an admin who sets one later sees a
  real figure rather than a zero. With no cap there is no window to take, so the counter
  tumbles on `DEFAULT_WINDOW` (a day) and cannot climb for ever.

This replaced `generation_usage`, which wrote **one row per generation** and counted them
over a trailing window. That was correct and answered a question the content tables cannot
(`test_sessions` also holds retakes and share copies, `taxi_exam_sets` holds `sourceSetId`
copies, deleting a lecture would have refunded its quota, and finished `jobs` rows are
swept after five days) — but it was a table that grows for ever to hold a number a single
integer holds, and nothing ever deleted a row from it. It was **dropped in `0006`** on
2026-12-08, having never held a row.

**The accepted cost:** successes-only counting plus a pre-check means several runs started at
the same instant all pass before any of them increments, so a determined user can exceed a cap by
however many they can hold in flight. `rateLimitModelCalls` bounds that. Reserving a row up
front would mean either charging for failures or sweeping reservations at boot, and neither is
worth it for a bound this soft.

---

## Data

One Drizzle schema file, **27 tables**: Better Auth's identity set, then lectures, files
and images, tutorials and their translations, test sessions and questions, vocabulary,
progress, app settings, the model catalogue, jobs, content shares, role limits, per-user limit
overrides and per-user usage, and the taxi-exam tables.

**Four dead tables were dropped in `0008` on 2026-12-08**, taking the count from 31 to 27:
`lecture_chunks` (only the seed ever wrote one, nothing read one), `chatbot_messages` (no
reference anywhere in `src`), `chatbot_conversations` and `notes` (both only *counted* and
*deleted* by the admin user panel, so nothing ever created a row — today's chatbot is
stateless streaming chat and there is no notes feature). Their 10 rows were dumped to
`dead-tables-backup-2026-12-08.json` at the project root first. Measured after migrating:
the ledger holds 9 rows, the database 27 public base tables, and
`scripts/tmp-live-vs-schema.ts` reports `SAFE: push would only create 0 table(s) and drop
nothing`.

A table the admin panel counts still looks alive to a grep. Three of those four had
references *only* in `modules/users/service.ts`, which counts every user-scoped table for
the activity list and deletes from each when an account goes. When auditing for a dead
table, look for an `insert`, not for the identifier.

The driver is `drizzle-orm/neon-serverless` — a **WebSocket** pool driver. This matters for
hosting; see [Database portability](#database-portability).

Migrations were squashed to a single baseline on 2026-12-06, and **eight ordinary
migrations have been generated on top of it since**: `0001` adds `llm_models.proLocked`,
`0002` adds `role_limits` and `generation_usage`, `0003` adds `user_limits` and
`app_settings.maxUploadMb`, `0004` adds `user_usage`, `0005` backfills a usage row for
every existing non-admin account, `0006` drops the superseded `generation_usage`, `0007`
adds `user.blocked_at` and `blocked_until`, and `0008` drops the four dead tables above.
`0001`-`0005` and `0007` are purely additive — `CREATE TABLE`, `ADD COLUMN`,
a foreign key and an index, with no drop and no rename — so an older engine keeps running
against a migrated database, Drizzle selecting columns by name.

`db:migrate` is a no-op against a database already carrying them and builds a correct one
from empty.

> [!IMPORTANT]
> **Nothing in the deploy runs migrations.** The production image's `CMD` is
> `node dist/server.js` and no start script calls `drizzle-kit`, so `pnpm db:migrate` is a
> manual step that must happen **before** the new engine serves: code selecting
> `maxUploadMb` from a database without the column fails every `app_settings` read, which
> is every model call.
>
> **A migration that drops something reverses that order: code first, migration second.**
> `0008` is the first such migration, and applying it ahead of the code broke the deployed
> engine's admin Users list and user deletion — the old `users/service.ts` counted `notes`
> and `chatbot_conversations`, and its user-delete transaction ran `tx.delete(notes)`, so
> the whole delete rolled back. Additive and destructive migrations have opposite safe
> orders; check which kind the generated SQL is before applying it.

> [!CAUTION]
> Never hand-edit the baseline SQL or its snapshot. Drizzle keys its ledger on the file's
> hash: editing the file makes `db:migrate` believe it was never applied and try to create
> every table again. Ordinary changes are ordinary — edit `schema.ts`, `db:generate`, review
> the SQL, `db:migrate`.

Vocabulary scheduling uses `@open-spaced-repetition/sm-2`. Ownership is checked explicitly per
request and a miss returns **404, not 403**, so asking cannot confirm that someone else's
content exists.

---

## Configuration

Parsed through a Zod schema at import time in `src/core/config.ts`. **Adding an environment
variable means adding it there** — otherwise it is invisible to the app. Names and defaults
below; no values are published in this repository.

| Variable | Default | Notes |
|---|---|---|
| `DATABASE_URL` | — | **Required.** The only one. |
| `PORT` | `3001` | |
| `NODE_ENV` | `development` | `development` \| `production` \| `test` |
| `FRONTEND_URL` | `http://localhost:3000` | **Comma-separated list** of every origin the view is served from |
| `ENGINE_PUBLIC_URL` | `http://localhost:$PORT` | Comma-separated. The OAuth `redirect_uri` is built from this — set it, or the provider is handed a localhost callback |
| `BETTER_AUTH_SECRET` | — | **Required in production**; the process refuses to boot without it. 32+ chars advised |
| `COOKIE_DOMAIN` | — | The domain Better Auth's cookies are scoped to. **Ignored unless this engine's own host is that domain or a subdomain of it**, with a warning on startup — see below |
| `TRUST_PROXY` | `false` | Set `true` behind any load balancer |
| `EMAIL_FROM` | placeholder | Sender for verification and reset mail |
| `RESEND_API_KEY` | — | Transactional email |
| `GOOGLE_CLIENT_ID` / `_SECRET` | — | **Both halves** or the provider does not register |
| `GITHUB_CLIENT_ID` / `_SECRET` | — | Likewise |
| `AWS_REGION`, `AWS_S3_BUCKET` | — | Object storage |
| `AWS_ACCESS_KEY_ID` / `AWS_SECRET_ACCESS_KEY` | — | See [Storage portability](#storage-portability) |
| `AWS_S3_PREFIX` | `my-private-apps` | Key prefix |
| `OPENROUTER_API_KEY` | — | Inference |
| `LITEPARSE_MODEL_DIR` | — | Directory *containing* `ocria-nano/`, the OCR model. Unset, the parser looks in `LOCALAPPDATA`/`HOME`, which is right locally and wrong in a container. The image ships the model and sets this; without it every upload fails `OCR_MODEL_MISSING` while the rest of the engine serves |
| `LITEPARSE_POOL_SIZE` | `1` | Files extracted at once, one worker process each. The largest memory lever: measured in the production image with three uploads at once, **1 worker peaks at 439 MiB / 25.5s, 2 at 705 MiB / 18.2s**. The queue is in-process, so running out of memory loses sign-in too, not just uploads |
| `TTS_MODEL_DIR` | `models/vits-piper-…` | Voice weights on disk |
| `TTS_THREADS` | `2` | 1–8 |
| `JOB_CONCURRENCY` | `12` | 1–64. Width of the `generate` lane |
| `RATE_LIMIT_PER_MINUTE` | `20` | 1–10 000. Per user, **in-memory, per instance** |
| `TEST_USER_EMAIL` | — | Test harness only. The process **refuses to boot in production** if it is set |

Secrets belong in your platform's secret store, injected as environment variables. Nothing is
read from a committed file.

### Session cookies

The session is an **HttpOnly cookie** set by the engine, which the view reads two ways: the
browser sends it back with `credentials: "include"`, and server components forward the
incoming `cookie` header by hand. Three attributes decide whether any of that works.

> [!CAUTION]
> A browser **discards** a `Set-Cookie` whose `Domain` is not the host it is talking to, or
> a parent of it. It is not a no-op — the cookie never exists. So `COOKIE_DOMAIN` left at a
> production value on a laptop made every sign-in succeed and then immediately ask to sign
> in again, with no error anywhere: the callback answered `302`, and the next
> `/api/auth/get-session` answered **`200` with a body of `null`**, which is what Better
> Auth sends when there is no session. Measured on 2026-12-08:
> `Domain=bobbyugbebor.store` on a `Set-Cookie` from `http://localhost:3001`.

`cookieDomainFor` (`core/origins.ts`, 5 tests) is the guard: the domain is applied exactly
when the browser would accept it — this engine's host is that domain or a subdomain of it —
and `config.ts` warns on startup whenever it has to ignore the setting. Keyed on the host
rather than on `NODE_ENV`, because the browser's rule is about the host and nothing else.

On localhost the domain is therefore dropped and the cookie is **host-only**, which is why
`localhost:3000` and `localhost:3001` share one session: `SameSite` ignores the port, so a
host-only cookie on `localhost` is sent to both.

`sameSite: "lax"` is correct **only while the view and the engine are the same site** — the
same registrable domain, ports and subdomains ignored. Two subdomains of
`bobbyugbebor.store` qualify. Two different domains (a `*.vercel.app` view against a
`*.onrender.com` engine) do not, and there `Lax` means the browser never sends the cookie on
a cross-site `fetch`; that needs `sameSite: "none"` with `secure: true`, and is then also
subject to the browser's third-party cookie rules. Check which case you are in before
changing it.

Also note `get-session` never returns 401, so **a 200 is not proof of a session**;
`lib/server-auth.ts` relies on the `null` body, not the status.

---

## Running it

### Locally

Requires **Node 26+** and `pnpm@12`. The images pin Node 26 on Debian 13 (trixie).
Corepack is no longer distributed with Node from v25, so pnpm is installed with npm.

```bash
pnpm install
pnpm tts:voice          # fetch the Finnish Piper voice (~21 MB, not committed)
pnpm db:migrate         # apply the baseline
pnpm dev                # tsx watch, port 3001
```

| Command | |
|---|---|
| `pnpm dev` | watch mode |
| `pnpm build` / `pnpm start` | `tsc` → `dist/`, then run it |
| `pnpm typecheck` | `tsc --noEmit` **and** the Drizzle project — both must pass |
| `pnpm test` | vitest, 14 files / 164 tests, all pure units |
| `pnpm format` / `format:check` | Prettier — `semi: false`, `printWidth: 100`, `endOfLine: "auto"`; `*.md` and `*.yaml` ignored |
| `pnpm db:generate` / `db:migrate` / `db:push` / `db:studio` | Drizzle Kit |
| `pnpm mcp` | the MCP server over stdio |

`tsx watch` restarts on every save, so boot recovery fires often in development — expect
in-flight jobs to be marked interrupted.

> [!NOTE]
> **ESM with Node16 resolution.** Every relative import carries a `.js` extension
> (`./core/config.js`) even though the source is `.ts`. This is non-negotiable at build time.

### Docker

The `Dockerfile` is a six-stage build. Stage 3 fetches the Piper voice from a pinned release
rather than committing 21 MB of weights; the `prod` target is the default and runs as the
`node` user with a `HEALTHCHECK` against `/health`.

```bash
# production image
docker build -t b-lang-engine .
docker run --rm -p 3001:3001 --env-file ./your.env b-lang-engine

# development image, with watch
docker build --target dev -t b-lang-engine:dev .
```

### Compose

Engine-only, for a local stack. Point `DATABASE_URL` at a managed Postgres or add your own
service.

```yaml
services:
  engine:
    build:
      context: .
      target: prod
    ports:
      - "3001:3001"
    env_file: ./your.env
    environment:
      NODE_ENV: production
      TRUST_PROXY: "false"
    healthcheck:
      test: ["CMD", "node", "-e", "fetch('http://127.0.0.1:3001/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"]
      interval: 30s
      timeout: 10s
      start_period: 40s
    deploy:
      replicas: 1        # not negotiable — see Operational contract
    init: true        # prompt `docker stop`; node as PID 1 forwards no signals
    restart: unless-stopped
```

---

## Operational contract

> [!WARNING]
> **Provision exactly one replica. `min = max = 1`. Disable autoscaling.**
>
> The job queue, the live-progress map and the SSE watcher list are process-local. A second
> instance booting runs `recoverInterruptedJobs()` and will mark the **first instance's**
> in-flight jobs as failed. The in-memory rate limiter is per-process for the same reason.
> A rolling deploy terminates in-flight generations; they are recorded as interrupted, never
> silently retried.
>
> This is a deliberate trade — it is what buys an idle deployment that costs nothing and needs
> no broker. Scaling out is a project, not a slider: it needs a shared queue, a shared
> progress channel and a distributed limiter.

| Concern | Position |
|---|---|
| **Health probe** | `GET /health` (also `/api/health` so the browser can reach it through the same `/api/` prefix) |
| **Readiness** | The process listens before it reconciles jobs or declares models, and none of that is awaited. It serves with the database or the provider unreachable, by design |
| **Graceful shutdown** | Not implemented. Expect in-flight jobs to be marked interrupted on the next boot |
| **Proxy** | Set `TRUST_PROXY=true` behind a load balancer. That sets Express's own `trust proxy` and **nothing else** — Better Auth resolves the client IP separately, through `advanced.ipAddress`, so the auth rate limiter is not covered by it. See the caution below |
| **SSE** | The job stream writes a `: keep-alive` comment frame every **25 s** and sets `X-Accel-Buffering: no`, so a 60 s idle timeout is ample for it. The **generation** streams carry no heartbeat — their longest silent gap is the model's time to first token, and an idle timeout measures silence between bytes, not total stream length. Size it against that gap |
| **Crash policy** | An unhandled *rejection* is logged and survived — the queue starts work without awaiting it, and serverless Postgres sleeps and reconnects, so a transient rejection is expected. An uncaught *synchronous* throw exits non-zero and lets the restart policy recover |
| **Logging** | Request logging and dev-event logging are development-only by design, with values sanitised: keys matching password/auth/cookie/secret/token are redacted, data URLs and binary dropped, long strings truncated |
| **Body limit** | 2 MB on every JSON route |
| **Writes** | A cookie-authenticated mutating request must carry an `Origin` this service knows |

> [!CAUTION]
> **If `x-forwarded-for` arrives here with more than one value, the auth rate limiter shares
> one bucket across every caller.** `auth.ts` sets
> `advanced.ipAddress.ipAddressHeaders: ['x-forwarded-for']` and no `trustedProxies`, and
> with no trusted list Better Auth trusts a forwarded header **only when it carries a single
> value**. A multi-hop header resolves to `null`, and the limiter then falls back to one
> shared per-path bucket — so one caller exhausting `/request-password-reset` (3 per minute)
> exhausts it for everyone.
>
> **Whether that is happening is a property of the deployment, so check before changing
> anything.** Two ways, both free: search the logs for Better Auth's own warning,
> `Rate limiting could not determine a client IP` (emitted once per process, the first time
> the fallback fires, so the logger must pass `warn`), or read the `x-forwarded-for` value on
> one ordinary production request.
>
> Measured with `tsx scripts/check-auth-client-ip.ts` against `@better-auth/core` 1.7.29:
>
> | `x-forwarded-for` | no `trustedProxies` | with them |
> |---|---|---|
> | `203.0.113.7` | `203.0.113.7` | `203.0.113.7` |
> | `1.2.3.4, 203.0.113.7` | **`null`** | `203.0.113.7` |
> | `203.0.113.7, 172.16.3.9, 10.1.2.3` | **`null`** | `203.0.113.7` |
>
> The fix is to set `advanced.ipAddress.trustedProxies` to the **real** CIDR ranges of
> whatever fronts this service; Better Auth then strips the chain from the right to the first
> untrusted hop. It is a deployment fact, not a code change, which is why it is not set here
> — and a wrong list is worse than none, because the rightmost *untrusted* value then wins
> and that one is chosen by the caller. Confirm the live header shape first, then set it.
> Note this is **not** the old "leftmost value is spoofable" bug: that was fixed upstream,
> and the failure mode now is a collapsed limiter rather than a bypassed one.

### Database portability

The driver is `@neondatabase/serverless` over **WebSockets**. Neon-hosted Postgres is
drop-in. **Amazon RDS and Azure Database for PostgreSQL are not** — they speak the wire
protocol over TCP. Either front them with Neon's WebSocket proxy, or swap
`drizzle-orm/neon-serverless` for `drizzle-orm/node-postgres` and add `pg`. Either route is confined to
`core/database/index.ts` — the proxy needs a `neonConfig.wsProxy` setup, the swap needs one
import and one dependency — and the schema, migrations and every query are untouched. Plan it as a deliberate step
rather than discovering it at deploy time.

### Storage portability

`core/storage/s3.ts` constructs its client with **static credentials** and sets no `endpoint`
or `forcePathStyle`.

- **ECS task roles, IRSA and Azure managed identity will not be picked up** as the code
  stands. Inject keys from Secrets Manager or Key Vault as environment variables, or widen the
  client to the default credential provider chain.
- **Azure Blob has no S3 API.** Running on Azure means either keeping object storage on AWS S3
  (supported today, nothing to change) or adding a storage adapter behind the `StorageError`
  boundary. The boundary is already there and is the only thing the rest of the code depends
  on — that is the room left for it.

### AWS

**ECS on Fargate behind an ALB.** One service, desired count 1, no scaling policy.

- Target group health check → `/health`. The ALB idle timeout measures silence between bytes, so size it against the generation streams' longest gap between frames (time to first token), not against total generation time.
- Secrets from **Secrets Manager** into the task definition as env, not baked into the image.
- S3 for uploads and cached audio; the bucket needs no `s3:ListBucket` — a missing object
  answers 403, which the cache treats as "not there".
- Postgres: Neon, or RDS with the driver swap above.
- Logs to CloudWatch via `awslogs`.
- Enable **ECS Exec** rather than opening SSH; the task runs as a non-root user.

App Runner is being sunset — use ECS. EKS works too, but a single-replica stateful service
gains nothing from it.

### Azure

**Container Apps.**

- `minReplicas: 1`, `maxReplicas: 1`. Disable every scale rule, **including** the default
  HTTP one.
- Ingress: external, target port 3001. Session affinity is irrelevant at one replica; the
  idle limit is not. The only documented knob is **premium ingress**
  `request-idle-limit` — minutes, default **4**, maximum **30** — and it is an *idle*
  limit, not a cap on total duration. Standard ingress exposes no documented equivalent,
  so validate a long generation against your own environment before trusting it.
- Health probe → `/health`.
- Secrets from **Key Vault** via a secret reference, surfaced as env.
- Image from **ACR**.
- Storage: see [Storage portability](#storage-portability) — keep S3, or write the adapter.
- Postgres: Neon, or Azure Database for PostgreSQL with the driver swap.

Container Instances also works and is simpler, but has no revision model and no managed
ingress worth having.

---

## Tests

```bash
pnpm test     # 14 files, 159 tests
```

All pure unit tests — nothing touches the database or the network. They cover the terminal
error handler (the only test of an HTTP response, and every route now depends on it), the rate
limiter, markdown block splitting, the tool registry, speaker-turn splitting for TTS,
taxi-exam logic, generation runs, question counting, listening-question framing, tutorial
permissions and runs, vocabulary breakdown, share permissions, and origin resolution.

> [!CAUTION]
> The taxi-exam generation orchestrator and the job queue itself have **no tests**. Treat
> changes there as unprotected and verify by running something real.

`scripts/` holds what the unit tests cannot: eight checks that talk to the real database,
the real provider or the real gate. It was cleared of one-off leftovers on 2026-12-07, so
treat it as curated rather than scratch space.

```bash
tsx scripts/tmp-live-vs-schema.ts    # MANDATORY before any db:push — prints what it
                                     # would create and what it would DROP
tsx scripts/tmp-share-revoke.ts      # public-template copies survive un-publishing
tsx scripts/tmp-read-caches.ts       # the app_settings and llm_models read caches: a hit,
                                     # a clear on write, and the in-flight guard
tsx scripts/tmp-role-limits-check.ts # the role-limit chain, end to end on the real
                                     # database; creates and deletes its own pro account
tsx scripts/tmp-testing-gate.ts      # reads the testing-controls gate without booting
tsx scripts/tmp-local-db-check.ts    # the app's own driver reaches local Postgres
tsx scripts/tmp-ws-proxy-gate.ts     # the wsproxy gate, with no database at all
tsx scripts/check-auth-client-ip.ts  # what Better Auth resolves as the client IP
node scripts/tmp-tts-bench.mjs       # re-measure synthesis timings
```

`fetch-tts-voice.sh` is the ninth; it is wired into `package.json` and
`core/tts/piper.ts` rather than run by hand.

---

## Repository layout

```
src/
  app.ts                 Express app: mounting, CORS, body limits, error handler
  server.ts              listen, crash guards, boot reconciliation
  core/
    auth/                Better Auth config, guards, device-approval page
    config.ts            the Zod env schema — the source of truth
    database/            one schema file, 28 tables
    http/                error-handler · rate-limit · security
    jobs/                the queue: lanes, cancellation, recovery
    llm/                 factory · catalogue · capability verification
    tts/                 Piper · OpenRouter voices · cache · speaker turns
    ocr/ pdf/ vision/    extraction stack
    storage/             S3 boundary
  modules/<feature>/     routes.ts · service.ts · validation.ts
  mcp/                   MCP server over stdio
corpus2/                 the Finnish legal corpus
drizzle/                 one squashed baseline migration
scripts/                 8 operational procedures (see Tests)
```

---

<div align="center">

**Private project.** Published for review, not for redistribution.

</div>
