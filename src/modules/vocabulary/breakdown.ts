import { LLMClientFactory } from "../../core/llm/factory.js"
import { apiKeyFor } from "../../core/llm/catalogue.js"
import { LLMError } from "../../core/llm/client.js"

/**
 * One LLM call that writes a Finnish word's grammar breakdown as markdown.
 *
 * Markdown, not a json_schema: the output is prose a learner reads, so it needs no
 * structured-output capability and runs on the tutorial chain. The prompts mandate a
 * fixed set of `##` headings so the UI can render it with the shared markdown renderer
 * and the deep/shallow shapes stay predictable.
 */

export type BreakdownDepth = "deep" | "shallow"

interface BreakdownInput {
  word: string
  /** Only when the learner already knows it; usually empty, and then the agent writes it. */
  translation: string
  context: string
  depth: BreakdownDepth
  model: string
}

export interface BreakdownResult {
  markdown: string
  /** The `## Translation` gloss, for the word's own column. Null if it could not be read. */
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
  "type (1–6) and why that type. If it is a noun or adjective, state its nominative singular.",
  "## Word parts",
  "If this is a compound word (yhdyssana), split it into its component words and give each",
  "one's own meaning — e.g. taksinkuljettaja → taksi (taxi) + kuljettaja (driver), and",
  "lentokenttä → lento (flight) + kenttä (field). If the word is a single root, say so in",
  "one line.",
  "## Spoken form",
  "The everyday colloquial (puhekieli) form, if it differs from the standard written word",
  "— e.g. minä → mä, punainen → punanen, me olemme → me ollaan. If the spoken form is the",
  "same as the written word, say so in one line.",
  "## Stem",
  "The vartalo used for inflection, and any consonant gradation (e.g. kk→k, tt→t, p→v).",
  "## Key forms",
  "For a noun or adjective, one markdown table with a Case column, a Singular column and a",
  "Plural column, covering: nominative, partitive, genitive, missä (inessive), mistä",
  "(elative), mihin (illative), millä (adessive), miltä (ablative) and mille (allative).",
  "For a verb, give the present tense for all six persons (minä…he), the first infinitive,",
  "the imperfect (past) for all six persons, and the past participle.",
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

/**
 * Pull the `## Translation` gloss back out, so the word's own `translation` column can
 * be filled from the same call that writes the breakdown. Markdown rather than a
 * json_schema keeps this on the tutorial chain (see the note on this file), and a
 * missing or malformed section simply yields null — the breakdown itself still stands.
 */
export function parseTranslation(markdown: string): string | null {
  const lines = markdown.split("\n")
  const start = lines.findIndex((line) => /^##\s*Translation\s*$/i.test(line.trim()))
  if (start === -1) return null

  for (const line of lines.slice(start + 1)) {
    const trimmed = line.trim()
    if (trimmed.startsWith("##")) break
    // Drop a list marker or blockquote the model may add, then markdown emphasis.
    const cleaned = trimmed
      .replace(/^[-*>\s]+/, "")
      .replace(/[*_`]/g, "")
      .trim()
    if (cleaned) return cleaned.slice(0, 500)
  }
  return null
}

// Free models on the tutorial chain reason before answering, and that reasoning
// (~1300 tokens, measured) is spent whatever the answer's size. A tight cap is spent
// entirely on reasoning and the answer comes back empty with finish_reason "length",
// so both budgets leave generous room on top of the reasoning overhead.
// A deep answer is ~600 tokens of markdown. The rest is headroom for models that emit
// reasoning tokens first: those count against max_tokens, and a tight cap is spent
// entirely on reasoning, returning finish_reason "length" with no content at all. The
// same headroom the taxi-exam batch generator keeps, for the same measured reason.
const DEEP_MAX_TOKENS = 6000
const SHALLOW_MAX_TOKENS = 3000

export async function generateVocabularyBreakdown({
  word,
  translation,
  context,
  depth,
  model,
}: BreakdownInput): Promise<BreakdownResult> {
  const operation = `vocabulary.breakdown.${depth}`
  const factory = LLMClientFactory.getInstance()
  const client = factory.getClient(await apiKeyFor(model))

  const userLines = [`Finnish word: ${word}`]
  // Normally absent — the learner is adding a word they do not know. When they did give
  // a meaning it is a hint, not the answer, so a wrong guess cannot derail the grammar.
  if (translation.trim()) userLines.push(`The learner thinks it means: ${translation.trim()}`)
  if (context.trim()) userLines.push(`Example or context the learner saved: ${context.trim()}`)

  const messages = [
    { role: "system" as const, content: depth === "deep" ? DEEP_SYSTEM : SHALLOW_SYSTEM },
    { role: "user" as const, content: userLines.join("\n") },
  ]
  const maxTokens = depth === "deep" ? DEEP_MAX_TOKENS : SHALLOW_MAX_TOKENS

  factory.logRequest({ model, operation, messages, temperature: 0.3, maxTokens })
  const startedAt = Date.now()
  const completion = await factory.executeWithRetry(
    () =>
      client.chat.completions.create({ model, temperature: 0.3, max_tokens: maxTokens, messages }),
    { model, operation },
  )
  const content = completion.choices[0]?.message?.content?.trim()
  factory.logResponse({
    model: completion.model,
    operation,
    success: !!content,
    duration: Date.now() - startedAt,
    tokensUsed: completion.usage?.total_tokens,
    // A reasoning model can spend the whole budget thinking and return no content at
    // all; "length" here is what tells that apart from a refusal or an outage.
    finishReason: completion.choices[0]?.finish_reason ?? null,
  })
  // A reasoning model can spend the whole budget thinking and finish with no visible
  // text. That says nothing about the next model in the chain, so it gets its own code
  // and the caller skips this model rather than failing the request.
  if (!content) throw new LLMError("The model returned no breakdown.", "BREAKDOWN_EMPTY_RESPONSE")
  return { markdown: content, translation: parseTranslation(content) }
}

/** A model that finished without writing any visible text; try the next one. */
export function isEmptyBreakdownError(error: unknown): boolean {
  return error instanceof LLMError && error.code === "BREAKDOWN_EMPTY_RESPONSE"
}
