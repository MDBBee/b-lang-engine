import { logDevelopmentEvent } from "../logging.js"

const LIBRARY_URL = "https://api.fish.audio/model"
const PAGES = 5
const PAGE_SIZE = 100

const CHARACTER_TAGS =
  /(character-voice|entertainment|cartoon|anime|game|dramatic|announcer|monster|robot)/i

const FINNISH_SAMPLE =
  /\b(on|ja|ei|että|minä|hän|tämä|olen|kiitos|hyvää|päivää|mutta|niin|kun|joka|ovat|todella)\b/i

export type FishVoice = {
  id: string
  label: string
  gender: "female" | "male" | "unknown"
  sampleUrl: string
}

type LibraryItem = {
  _id: string
  title?: string
  tags?: string[]
  languages?: string[]
  like_count?: number
  samples?: Array<{ text?: string; audio?: string }>
}

let cached: { voices: FishVoice[]; at: number } | null = null
const CACHE_MS = 60 * 60 * 1000

function genderOf(tags: string): FishVoice["gender"] {
  if (/\bfemale\b/i.test(tags)) return "female"
  if (/\bmale\b/i.test(tags)) return "male"
  return "unknown"
}

async function fetchPage(page: number): Promise<LibraryItem[]> {
  const url = `${LIBRARY_URL}?language=fi&page_size=${PAGE_SIZE}&page_number=${page}`
  const response = await fetch(url, { headers: { Accept: "application/json" } })
  if (!response.ok) throw new Error(`Fish library HTTP ${response.status}`)
  const payload = (await response.json()) as { items?: LibraryItem[] }
  return payload.items ?? []
}

export async function finnishVoices(): Promise<FishVoice[]> {
  if (cached && Date.now() - cached.at < CACHE_MS) return cached.voices

  const items: LibraryItem[] = []
  try {
    for (let page = 1; page <= PAGES; page += 1) {
      const batch = await fetchPage(page)
      if (!batch.length) break
      items.push(...batch)
    }
  } catch (error) {
    logDevelopmentEvent("tts.voice_list_failed", {
      error: error instanceof Error ? error.message : String(error),
    })
    return cached?.voices ?? []
  }

  const voices = items
    .filter((item) => item.languages?.length === 1 && item.languages[0] === "fi")
    .filter((item) => FINNISH_SAMPLE.test(item.samples?.[0]?.text ?? ""))
    .map((item) => {
      const tags = (item.tags ?? []).join(",")
      return {
        voice: {
          id: item._id,
          label: `${(item.title ?? item._id).trim()}${genderOf(tags) === "unknown" ? "" : ` (${genderOf(tags)})`}`,
          gender: genderOf(tags),
          sampleUrl: item.samples?.[0]?.audio ?? "",
        } satisfies FishVoice,
        character: CHARACTER_TAGS.test(tags) || CHARACTER_TAGS.test(item.title ?? ""),
        likes: item.like_count ?? 0,
      }
    })
    .filter((entry) => !entry.character && entry.voice.gender !== "unknown")
    .sort(
      (left, right) =>
        right.likes - left.likes || left.voice.label.localeCompare(right.voice.label),
    )
    .map((entry) => entry.voice)

  cached = { voices, at: Date.now() }
  return voices
}
