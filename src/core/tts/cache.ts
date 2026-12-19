/**
 * Stored Finnish audio.
 *
 * Synthesis costs nothing per use but takes real CPU time — about ten seconds for a short
 * dialogue — far too long to make a student wait more than once. So a recording is made
 * once, kept in S3, and found again by the key its caller stored.
 *
 * **Why the caller stores the key.** This bucket's credentials have no `s3:ListBucket`,
 * which makes S3 answer 403 rather than 404 for a key that is simply absent — verified
 * for both HEAD and GET. Existence therefore cannot be probed, so whoever owns the audio
 * records its key instead. That is also a round trip faster on every replay.
 */
import { createHash } from "node:crypto"
import { env } from "../config.js"
import { getFileUrl, objectExists, uploadBuffer } from "../storage/s3.js"
import { synthesizeFinnish, voiceInstalled, TtsError } from "./piper.js"
import { synthesizeOpenRouter, wrapPcmAsWav } from "./openrouter.js"
import { voiceFormat, voiceVersion, type Voice } from "./voice.js"
import { assignVoices, speakerTurns } from "./turns.js"
import { apiKeyFor } from "../llm/catalogue.js"
import { logDevelopmentEvent } from "../logging.js"

/** How long a playback URL stays valid. Long enough to replay without re-fetching. */
const URL_LIFETIME_SECONDS = 6 * 60 * 60

/**
 * Content-addressed on the text *and* the voice, so the same script read by two voices
 * is two objects. Two questions sharing a script still share one recording.
 *
 * Exported because a caller holding an older key has no other way to tell whether it
 * belongs to the voice in force now: the bucket cannot be listed, so the key has to be
 * recomputed and compared rather than looked up.
 */
export function audioKeyFor(text: string, voice: Voice): string {
  const hash = createHash("sha256")
    .update(`${voiceVersion(voice)}|${text.trim()}`)
    .digest("hex")
  return `${env.AWS_S3_PREFIX}/tts/fi/${hash}.${voiceFormat(voice).extension}`
}

/**
 * The same recording, but owned by one lecture rather than shared with the whole app.
 *
 * A lecture's vocabulary audio has to be DELETABLE WITH THE LECTURE, and `audioKeyFor`
 * above cannot be: it is content-addressed on the text alone, so "kiitos" in a lesson and
 * "kiitos" in the grammar reference are the same object, and a listening question's stored
 * `audioKey` may be that object too. Deleting it with one lecture would leave the grammar
 * reference paying to re-synthesise it and a listening question fetching a 404 - that one
 * reuses its stored key without a HEAD, so it would fail silently to the device voice.
 *
 * So the lecture id goes in the path. The cost is honest and accepted: the same word in
 * two lectures is two objects and two syntheses. Within one lecture the hash still
 * de-duplicates, so a word repeated in its table is recorded once.
 */
export function lectureAudioKeyFor(lectureId: string, text: string, voice: Voice): string {
  const hash = createHash("sha256")
    .update(`${voiceVersion(voice)}|${text.trim()}`)
    .digest("hex")
  return `${env.AWS_S3_PREFIX}/tts/lectures/${lectureId}/${hash}.${voiceFormat(voice).extension}`
}

/**
 * Already stored, as far as can be told without listing the bucket.
 *
 * A HEAD that *succeeds* is unambiguous, and that is the only answer worth acting on.
 * This bucket has no `s3:ListBucket`, so an absent key answers 403 and the HEAD throws
 * rather than reporting false — verified, it comes back as "UnknownError". Any failure is
 * therefore treated as "not there", and the cost of being wrong is one re-synthesis.
 *
 * Worth the round trip because the alternative is paying a cloud voice per character on
 * every replay: `speakFinnishText` holds no key of its own, so without this check every
 * press of a speaker button in the grammar reference billed again.
 */
async function alreadyStored(key: string): Promise<boolean> {
  try {
    return (await objectExists(key)).exists
  } catch {
    return false
  }
}

/**
 * Recordings being made right now, by key.
 *
 * The stored object is what normally stops a second synthesis, but it only exists once the
 * first one has *finished*. Two callers arriving during those seconds both miss the HEAD
 * and both synthesise — which on a cloud voice is also two bills. That window is the
 * common case rather than a rare race: warming a generated test and opening its page
 * happen seconds apart, and they ask for the same keys in the same order.
 *
 * So a key in flight is shared instead of started again. One entry per key, dropped in
 * `finally`; afterwards the HEAD takes over, and a HEAD that succeeds is unambiguous.
 */
const inFlight = new Map<string, Promise<string>>()

/**
 * Synthesises this text in the given voice, stores it, and returns its key.
 *
 * Concurrent calls for the same key share one synthesis. `atKey` overrides where it is
 * stored, for content that owns its audio and must delete it later - see
 * `lectureAudioKeyFor`.
 */
export function storeFinnishAudio(text: string, voice: Voice, atKey?: string): Promise<string> {
  const trimmed = text.trim()
  // `atKey` is for a caller that owns where its audio lives - a lecture, which must be
  // able to delete its own. The HEAD check and the in-flight sharing below are the whole
  // reason to pass a key in rather than upload separately.
  const key = atKey ?? audioKeyFor(trimmed, voice)

  const started = inFlight.get(key)
  if (started) {
    logDevelopmentEvent("tts.joined_in_flight", {
      provider: voice.provider,
      characters: trimmed.length,
    })
    return started
  }

  const run = synthesizeAndStore(trimmed, key, voice).finally(() => inFlight.delete(key))
  inFlight.set(key, run)
  return run
}

async function synthesizeAndStore(trimmed: string, key: string, voice: Voice): Promise<string> {
  const { contentType } = voiceFormat(voice)

  if (await alreadyStored(key)) {
    logDevelopmentEvent("tts.cache_hit", { provider: voice.provider, characters: trimmed.length })
    return key
  }

  const startedAt = Date.now()
  const audio = await synthesize(trimmed, voice)
  await uploadBuffer(key, audio, contentType)

  logDevelopmentEvent("tts.synthesised", {
    provider: voice.provider,
    model: voice.provider === "openrouter" ? voice.model : "piper",
    characters: trimmed.length,
    bytes: audio.length,
    durationMs: Date.now() - startedAt,
  })

  return key
}

/**
 * The Piper check lives in this branch rather than ahead of it: a server with no voice
 * files installed can still speak through a cloud model, and checking first would have
 * failed that with "the Finnish voice is not installed".
 */
async function synthesize(text: string, voice: Voice): Promise<Buffer> {
  if (voice.provider === "server") {
    if (!voiceInstalled()) {
      throw new TtsError(
        "The local Finnish voice is not installed on the server. Ask an admin to choose another TTS model in Settings.",
        "TTS_VOICE_MISSING",
        503,
      )
    }
    // Piper has one voice, so a dialogue's labels are only stripped, never assigned.
    return synthesizeFinnish(
      speakerTurns(text)
        .map((turn) => turn.text)
        .join(" "),
    )
  }

  const apiKey = await apiKeyFor(voice.model)
  const turns = assignVoices(speakerTurns(text), voice.voices)

  /**
   * One request per turn, concatenated.
   *
   * A provider request takes one voice, so two speakers cannot come from one call. The
   * mp3 frames are joined rather than re-encoded: the segments share an encoder and
   * sample rate, so players read the result as one stream, and decoding to splice would
   * mean an audio library for no audible gain. Sequential rather than parallel to stay
   * inside the provider's rate limit on a long dialogue.
   */
  const clips: Buffer[] = []
  let pcm: { rate: number; channels: number } | null = null

  for (const turn of turns) {
    const result = await synthesizeOpenRouter(
      turn.text,
      voice.model,
      voice.label,
      apiKey,
      turn.voice,
      voice.format,
    )
    clips.push(result.audio)
    pcm ??= result.pcm
  }

  if (!clips.length) throw new TtsError("Nothing to speak", "TTS_EMPTY_TEXT", 400)

  const joined = clips.length === 1 ? clips[0] : Buffer.concat(clips)
  // One header over the joined samples, never one per turn.
  return pcm ? wrapPcmAsWav(joined, pcm.rate, pcm.channels) : joined
}

/** A temporary URL the browser can play. */
export function playbackUrl(key: string): Promise<string> {
  return getFileUrl(key, URL_LIFETIME_SECONDS)
}
