import { LLMClientFactory } from "../../core/llm/factory.js"
import { apiKeyFor } from "../../core/llm/catalogue.js"
import { LLMError } from "../../core/llm/client.js"
import type { ThinkingEffort } from "../settings/service.js"

export type BreakdownDepth = "deep" | "shallow"

interface BreakdownInput {
  word: string
  depth: BreakdownDepth
  model: string
  effort: ThinkingEffort
  signal?: AbortSignal
}

export interface BreakdownResult {
  markdown: string
  translation: string | null
}

const DEEP_SYSTEM = [
  "You are a Finnish grammar tutor writing for an English-speaking learner who has just",
  "met this word and does not yet know what it means. Break it down completely.",
  "Write GitHub-flavoured markdown using exactly these second-level headings, in this",
  "order, with nothing above the first heading and nothing outside them:",
  "",
  "## Translation",
  "The English meaning as a short gloss only — a few words, no full sentence, no notes.",
  "This single line is read on its own, so it must stand alone (e.g. 'city, town').",
  "## Meaning",
  "The literal meaning, then the natural meaning if it differs, in one or two sentences.",
  "## Word class",
  "Noun, verb, adjective, adverb, pronoun, particle, etc. If it is a verb, state its verb",
  "type (1–6) and why that type. If it is a noun or adjective, state its nominative singular",
  "and its noun/adjective type.",
  "## Word parts",
  "Split the word into its parts and gloss every part, whether it is compound or derived:",
  "a compound word (yhdyssana) into its component words — taksinkuljettaja → taksi (taxi) +",
  "kuljettaja (driver), lentokenttä → lento (flight) + kenttä (field); a derived word into",
  "root plus suffix, naming what the suffix does — kirjasto → kirja (book) + -sto (a",
  "collection of), opettaja → opettaa (to teach) + -ja (the one who does it), nopeasti →",
  "nopea (fast) + -sti (adverb ending). If the word is a single unanalysable root, say so in",
  "one line.",
  "## Spoken form",
  "The everyday colloquial (puhekieli) form, if it differs from the standard written word",
  "— e.g. minä → mä, punainen → punanen, me olemme → me ollaan. If the spoken form is the",
  "same as the written word, say so in one line.",
  "## Stem and gradation",
  "The vartalo used for inflection (and the plural stem if it differs). Then consonant",
  "gradation (astevaihtelu) in full, because it is what makes the forms below look",
  "irregular:",
  "- whether the word gradates at all; if it does not, say so in one line and move on.",
  "- the pair, written strong→weak, naming its kind: kk→k, pp→p, tt→t, k→(nothing), p→v,",
  "  t→d, nk→ng, mp→mm, lt→ll, nt→nn, rt→rr.",
  "- the direction. For a noun or adjective gradation is usually direct (suora): the",
  "  nominative is strong and the genitive, inessive and the other closed-syllable forms are",
  "  weak. Some are inverse (käänteinen), e.g. side : siteen. Say which this word is.",
  "- for a verb, which forms are strong and which are weak — in types 1 and 2 the infinitive",
  "  is strong and the present-tense persons gradate (lukea : luen, nukkua : nukun), while in",
  "  types 3–5 the infinitive is weak and the present is strong (nousta : nousen).",
  "- one strong and one weak real form of THIS word side by side, so the pair is visible.",
  "## Key forms",
  "Every form in this section needs a real, very common example of the word in use — the",
  "example is the most important part of the section, so never leave one out, never reuse",
  "the same example twice, and keep each to one short everyday sentence. Write each Example",
  "cell as `Finnish sentence — English translation`.",
  "",
  "For a noun or adjective, give TWO markdown tables with the header",
  "`| Case | Form | Example |`, one headed `**Singular**` and one headed `**Plural**`, each",
  "covering, in this order: nominative, partitive, genitive, missä (inessive), mistä",
  "(elative), mihin (illative), millä (adessive), miltä (ablative), mille (allative). Both",
  "tables are required: the plural forms are what a learner is missing, so give a real",
  "example for every plural case too.",
  "",
  "For a verb, give three markdown tables with the header `| Form | Finnish | Example |`:",
  "`**Present**` with all six persons (minä, sinä, hän, me, te, he) plus the negative",
  "(en/et/ei… + the connegative stem); `**Imperfect (past)**` with all six persons plus its",
  "negative (en ollut… + the past participle); and `**Other key forms**` covering the first",
  "infinitive, the perfect (olen …nut), the conditional (-isi-, minä and hän), the imperative",
  "(sinä and te), the passive, and the past participle (-nut/-nyt).",
  "## Comparison",
  "For an adjective, one markdown table with the header `| Degree | Finnish | Example |`",
  "covering the positive, the comparative (-mpi, e.g. nopea → nopeampi) and the superlative",
  "(-in, e.g. nopea → nopein), each with an example sentence, and then the genitive and",
  "partitive of the comparative and superlative (nopeamman, nopeampaa, nopeimman, nopeinta),",
  "since those are where learners go wrong. Also name the adverb formed from it where one",
  "exists (nopea → nopeasti). If the word is not an adjective, write one line saying",
  "comparison does not apply and nothing more.",
  "## Ownership forms",
  "The possessive suffix forms (omistusliite) for all six persons — minun …-ni, sinun …-si,",
  "hänen …-nsa/-nsä, meidän …-mme, teidän …-nne, heidän …-nsa/-nsä. Give the real inflected",
  "word each time, not just the ending. If the word cannot take a possessive suffix (most",
  "verbs, particles and adverbs), write one line saying so and why.",
  "## Common usages",
  "One markdown table with exactly two columns and the header `| Suomi | English |`, with",
  "four to six rows. Each Suomi cell is one short, real collocation or sentence that uses",
  "the word; the English cell translates it. Keep every row short.",
  "## Notes",
  "Register, nuance, common learner mistakes or false friends. A few lines at most.",
  "",
  "Be accurate. If you are unsure of a form, say so rather than inventing it. Do not add",
  "any heading that is not listed above and do not wrap the answer in a code fence.",
  "This breakdown is the learner's whole reference for the word, so it has to be complete:",
  "do not shorten a table, skip the plural, or drop an example to save space.",
].join("\n")

const SHALLOW_SYSTEM = [
  "You are a Finnish tutor writing for an English-speaking learner who has just met this",
  "word and does not yet know what it means.",
  "Write GitHub-flavoured markdown using exactly these second-level headings, in this",
  "order, with nothing above the first heading and nothing outside them:",
  "",
  "## Translation",
  "The English meaning as a short gloss only — a few words, no full sentence, no notes.",
  "This single line is read on its own, so it must stand alone (e.g. 'however, nevertheless').",
  "## Meaning",
  "The literal English meaning in one or two sentences.",
  "## Usages",
  "One or two example sentences, each as 'Finnish — English'.",
  "",
  "Do not add any other heading, commentary, or code fence.",
].join("\n")

export function parseTranslation(markdown: string): string | null {
  const lines = markdown.split("\n")
  const start = lines.findIndex((line) => /^##\s*Translation\s*$/i.test(line.trim()))
  if (start === -1) return null

  for (const line of lines.slice(start + 1)) {
    const trimmed = line.trim()
    if (trimmed.startsWith("##")) break
    const cleaned = trimmed
      .replace(/^[-*>\s]+/, "")
      .replace(/[*_`]/g, "")
      .trim()
    if (cleaned) return cleaned.slice(0, 500)
  }
  return null
}

const DEEP_MAX_TOKENS = 16000
const SHALLOW_MAX_TOKENS = 3000

export async function generateVocabularyBreakdown({
  word,
  depth,
  model,
  effort,
  signal,
}: BreakdownInput): Promise<BreakdownResult> {
  const operation = `vocabulary.breakdown.${depth}`
  const factory = LLMClientFactory.getInstance()
  const client = factory.getClient(await apiKeyFor(model))

  const messages = [
    { role: "system" as const, content: depth === "deep" ? DEEP_SYSTEM : SHALLOW_SYSTEM },
    { role: "user" as const, content: `Finnish word: ${word}` },
  ]
  const maxTokens = depth === "deep" ? DEEP_MAX_TOKENS : SHALLOW_MAX_TOKENS

  factory.logRequest({ model, operation, messages, temperature: 0.3, maxTokens })
  const startedAt = Date.now()
  const completion = await factory.executeWithRetry(
    () =>
      client.chat.completions.create(
        {
          model,
          temperature: 0.3,
          max_tokens: maxTokens,
          reasoning_effort: effort,
          messages,
        },
        { signal },
      ),
    { model, operation },
  )
  const content = completion.choices[0]?.message?.content?.trim()
  factory.logResponse({
    model: completion.model,
    operation,
    success: !!content,
    duration: Date.now() - startedAt,
    tokensUsed: completion.usage?.total_tokens,
    finishReason: completion.choices[0]?.finish_reason ?? null,
  })
  if (!content) throw new LLMError("The model returned no breakdown.", "BREAKDOWN_EMPTY_RESPONSE")
  return { markdown: content, translation: parseTranslation(content) }
}

export function isEmptyBreakdownError(error: unknown): boolean {
  return error instanceof LLMError && error.code === "BREAKDOWN_EMPTY_RESPONSE"
}
