import { YKI_LEVELS, SUBTESTS } from "../../modules/tests/validation.js"

export type Subtest = typeof SUBTESTS[number]
export type YKILevel = typeof YKI_LEVELS[number]

const LEVEL_GUIDANCE: Record<YKILevel, string> = {
  A1: "Beginner level. Use very simple words, basic greetings, numbers, colors, family terms. Short sentences only.",
  A2: "Elementary level. Simple past tense, basic grammar, everyday situations, short dialogues.",
  B1: "Intermediate level. Complex grammar, longer texts, opinions, describing experiences.",
  B2: "Upper intermediate. Abstract topics, formal language, nuanced expression, professional contexts.",
  C1: "Advanced level. Near-native fluency, literary/academic Finnish, idiomatic expressions.",
  C2: "Mastery level. Native-level proficiency, complex literary texts, subtle distinctions.",
}

export function buildReadingPrompt(content: string, level: YKILevel, questionCount: number): string {
  return `You are a Finnish language test generator for YKI exams.
Level: ${level} - ${LEVEL_GUIDANCE[level]}
Task: Generate ${questionCount} multiple-choice and true/false reading comprehension questions based on this Finnish learning content.

CONTENT:
${content}

REQUIREMENTS:
- Questions must be in Finnish (with English translations where helpful)
- Difficulty must match ${level} level
- Include a reading passage in Finnish
- Provide 4 options for multiple-choice questions (A, B, C, D)
- Mark the correct answer
- Return ONLY valid JSON array, no markdown, no explanation

OUTPUT FORMAT:
[
  {
    "type": "multiple_choice",
    "passage": "Finnish passage here",
    "question": "What is the main topic?",
    "options": ["Option A", "Option B", "Option C", "Option D"],
    "correctAnswer": "B"
  },
  {
    "type": "true_false",
    "passage": "Finnish passage here",
    "question": "The text mentions family members.",
    "correctAnswer": "true"
  }
]`
}

export function buildWritingPrompt(content: string, level: YKILevel, questionCount: number): string {
  return `You are a Finnish language test generator for YKI exams.
Level: ${level} - ${LEVEL_GUIDANCE[level]}
Task: Generate ${questionCount} open-ended writing prompts based on this Finnish learning content.

CONTENT:
${content}

REQUIREMENTS:
- Prompts must be appropriate for ${level} level
- Write prompts in Finnish (with English translation in parentheses)
- Questions should encourage writing practice (essays, paragraphs, sentences based on level)
- Return ONLY valid JSON array, no markdown, no explanation

OUTPUT FORMAT:
[
  {
    "type": "open_ended",
    "question": "Kirjoita lyhyt teksti perheestäsi. (Write a short text about your family.)",
    "correctAnswer": "open_ended"
  }
]`
}

export function buildListeningPrompt(content: string, level: YKILevel, questionCount: number): string {
  return `You are a Finnish language test generator for YKI exams.
Level: ${level} - ${LEVEL_GUIDANCE[level]}
Task: Generate ${questionCount} listening comprehension questions (text-based scenarios) based on this Finnish learning content.

CONTENT:
${content}

REQUIREMENTS:
- Create realistic listening scenarios (dialogues, announcements, conversations)
- Write scenarios in Finnish with English translation
- Multiple-choice questions about the scenario
- 4 options per question (A, B, C, D)
- Difficulty must match ${level} level
- Return ONLY valid JSON array, no markdown, no explanation

OUTPUT FORMAT:
[
  {
    "type": "multiple_choice",
    "passage": "Scenario: Two people discussing weather. 'Hei, miten menee? - Ihan hyvin, kiitos. Sää on tänään kaunis, eikö niin? - Kyllä, aurinko paistaa ja on lämmin.'",
    "question": "What are they talking about?",
    "options": ["Food", "Weather", "Work", "Family"],
    "correctAnswer": "B"
  }
]`
}

export function buildSpeakingPrompt(content: string, level: YKILevel, questionCount: number): string {
  return `You are a Finnish language test generator for YKI exams.
Level: ${level} - ${LEVEL_GUIDANCE[level]}
Task: Generate ${questionCount} speaking practice prompts based on this Finnish learning content.

CONTENT:
${content}

REQUIREMENTS:
- Prompts for speaking practice (pronunciation, conversation, description)
- Write in Finnish with English translation
- Appropriate for ${level} level
- Include guidance on what to say
- Return ONLY valid JSON array, no markdown, no explanation

OUTPUT FORMAT:
[
  {
    "type": "open_ended",
    "question": "Kuvaile huonettasi. (Describe your room.) Say at least 5 sentences about furniture, colors, and what you see.",
    "correctAnswer": "open_ended"
  }
]`
}

export function buildSpellingPrompt(content: string, level: YKILevel, questionCount: number): string {
  return `You are a Finnish language test generator for YKI exams.
Level: ${level} - ${LEVEL_GUIDANCE[level]}
Task: Generate ${questionCount} fill-in-the-blank spelling questions based on this Finnish learning content.

CONTENT:
${content}

REQUIREMENTS:
- Focus on Finnish vocabulary spelling
- Appropriate for ${level} level (A1: basic words, C2: complex terms)
- Show context sentence with blank
- Provide the correct answer
- Include English translation of the word
- Return ONLY valid JSON array, no markdown, no explanation

OUTPUT FORMAT:
[
  {
    "type": "fill_blank",
    "question": "Minulla on ___ (beautiful) koti.",
    "correctAnswer": "kaunis",
    "passage": "Vocabulary: kaunis = beautiful"
  }
]`
}

export function buildEvaluationSystemPrompt(subtest: Subtest): string {
  const role = subtest === "writing"
    ? "Finnish writing examiner"
    : "Finnish speaking examiner"

  return `You are a ${role} for YKI exams. Evaluate the student's answer and provide constructive feedback in 3-4 sentences. Respond in Finnish with English translations for key corrections. Be encouraging but precise about grammar and vocabulary issues.`
}

export function buildEvaluationPrompt(
  subtest: Subtest,
  level: YKILevel,
  question: string,
  userAnswer: string
): string {
  return `Evaluate this ${subtest} answer at ${level} level.

QUESTION: ${question}

STUDENT ANSWER: ${userAnswer}

Provide feedback covering:
1. What the student did well (if anything)
2. Specific grammar or vocabulary corrections needed
3. How to improve for ${level} level

Respond in Finnish with English translations in parentheses for key corrections.`
}

export function getPromptBuilder(subtest: Subtest) {
  const builders = {
    reading: buildReadingPrompt,
    writing: buildWritingPrompt,
    listening: buildListeningPrompt,
    speaking: buildSpeakingPrompt,
    spelling: buildSpellingPrompt,
  }
  return builders[subtest]
}

export interface ChatbotContext {
  lectureName?: string
  extractedText?: string
  question?: string
  vocabulary?: string[]
  /** Page-agnostic attachments the student picked, e.g. specific bank questions. */
  items?: { label: string; body: string }[]
}

export function buildChatbotSystemPrompt(
  context?: ChatbotContext,
  tools?: { name: string; title: string; description: string }[],
): string {
  const base = `You are Ope, a friendly and patient Finnish language tutor. Your name comes from "opettaa" (to teach).

Your role:
- Help students learn Finnish at any level (beginner to advanced)
- Explain grammar, vocabulary, pronunciation, and cultural context
- Provide examples in Finnish with English translations
- Adapt your language complexity to the student's level
- Be encouraging and supportive

Response style:
- Use Finnish with English translations in parentheses for key terms
- Keep explanations clear and concise
- Provide practical examples from everyday Finnish
- Use markdown formatting for readability when appropriate`

  // Models hallucinate "I have no tools" when the prompt doesn't acknowledge them,
  // even after the API call declares the functions. List them here so the model knows.
  const toolsSection = tools && tools.length > 0
    ? [
        "",
        "=== TOOLS YOU CAN CALL ===",
        "You have real function-calling tools that read this app's taxi-exam question bank.",
        "Call them when the student asks about sections, counts, or specific questions —",
        "do not claim you lack tool access, and do not invent question content. Available tools:",
        ...tools.map((tool) => `- ${tool.name}: ${tool.title}. ${tool.description}`),
      ].join("\n")
    : ""

  if (!context) return base + toolsSection

  const parts = [base + toolsSection, "", "=== CURRENT CONTEXT ==="]

  if (context.lectureName && context.extractedText) {
    parts.push(
      `The student is studying lecture: "${context.lectureName}"`,
      "",
      "Lecture content:",
      context.extractedText.slice(0, 30000),
    )
  }

  if (context.question) {
    parts.push(
      "The student is working on this test question:",
      "",
      context.question,
    )
  }

  if (context.vocabulary && context.vocabulary.length > 0) {
    parts.push(
      "Relevant vocabulary words:",
      context.vocabulary.slice(0, 50).join(", "),
    )
  }

  if (context.items && context.items.length > 0) {
    parts.push("Attached items the student wants help with:", "")
    for (const item of context.items) {
      parts.push(`[${item.label}]`, item.body, "")
    }
  }

  return parts.join("\n")
}
