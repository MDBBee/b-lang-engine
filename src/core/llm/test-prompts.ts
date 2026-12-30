import { TEST_DIFFICULTIES, MIXED_SKILLS, SUBTESTS } from "../../modules/tests/validation.js"

export type Subtest = (typeof SUBTESTS)[number]
export type MixedSkill = (typeof MIXED_SKILLS)[number]
export type TestDifficulty = (typeof TEST_DIFFICULTIES)[number]

const DIFFICULTY_GUIDANCE: Record<TestDifficulty, string> = {
  normal: "Normal (A1-B1). Simple vocabulary and grammar, short texts, everyday situations.",
  hard: "Hard (B2-C2). Abstract topics, formal and nuanced language, longer texts.",
}

export const TRANSLATION_READINGS_RULE = [
  "Return two translations, and they must not read the same.",
  "",
  'First "literal". It is a gloss showing how the Finnish is built, not English prose.',
  "Follow these rules exactly:",
  "- Keep the Finnish word order. Never move a word to where English would put it.",
  "- Say what each ending says: talossa → in-house, minulla → at-me, huomiseksi →",
  "  for-tomorrow, kaupungin → city's, bussilla → by-bus, kokeeseen → into-exam.",
  "- Hyphenate the English words that render one Finnish word, compounds included:",
  "  koulupäivä → school-day, taksinkuljettaja → taxi-driver.",
  "- Add no word Finnish does not have — no 'a', no 'the'. Where Finnish leaves the",
  "  subject in the verb ending, put it in brackets: Menen → (I) go.",
  "- Clumsy English is right here; that is what the field is for.",
  "",
  'Then "logical": the natural English a fluent speaker would use for the same meaning.',
  "",
  "Three done both ways, so you can see how far apart the two must be:",
  '  "Minulla on kaksi koiraa."',
  "    literal: At-me is two dogs.",
  "    logical: I have two dogs.",
  '  "Kyllä, tänään on vuoden viimeinen koulupäivä."',
  "    literal: Yes, today is year's last school-day.",
  "    logical: Yes, today is the last school day of the year.",
  '  "Haluaisin varata ajan huomiseksi."',
  "    literal: (I) would-want to-reserve time for-tomorrow.",
  "    logical: I'd like to book an appointment for tomorrow.",
  "",
  "If your literal reads like natural English, or like your own logical line, it is wrong.",
].join("\n")

const SITUATION_FIELD_RULE = [
  'SITUATION LINE — every listening question also carries a "situation" field:',
  "- ONE short Finnish sentence saying what kind of recording it is and who is speaking.",
  '- Good: "Kahden ystävän keskustelu." / "Kuulutus rautatieasemalla." /',
  '  "Opettajan ja opiskelijan keskustelu." / "Asiakkaan ja myyjän keskustelu."',
  "- It must NOT answer the question. Never put a place, time, number, price, platform,",
  "  object, person's choice or reason in it when the question asks about that, and never",
  '  reuse a word from "options" or "correctAnswer".',
  '- Bad: "Keskustelu kaupassa." when the question is "Missä he ovat?" — that is the answer.',
  "- Finnish, like the rest of the question. No English gloss.",
].join("\n")

const COMPREHENSION_TEXT_RULE = [
  "THE TEXT — every comprehension question is about the SAME four-paragraph text:",
  "- EXACTLY four paragraphs, separated by one blank line each. Not three, not five.",
  "- Continuous Finnish prose: each paragraph 2-4 sentences, and the four read as one",
  "  piece about a single subject, not four unrelated notes.",
  "- Built from the CONTENT above: the subject, the facts and the vocabulary come from it.",
  "- No headings, no numbering, no bullet points, and NO speaker labels. Never begin a line",
  '  with a capitalised word and a colon ("Aino:", "Kuulutus:") — the voice reads a line',
  "  like that as somebody speaking and drops the word itself.",
  '- Put the complete text in the FIRST comprehension question\'s "passage". In every later',
  '  comprehension question, leave "passage" out entirely: the test reuses the same text,',
  "  so writing it again only risks a copy that differs from the first.",
  '- Each question is answered from the text in one or two Finnish sentences, "type" is',
  '  "open_ended", there are NO options, and "correctAnswer" is a real model answer in',
  '  Finnish — never the word "open_ended".',
  "- Ask about different paragraphs across the questions, so the whole text is used.",
].join("\n")

export const QUESTION_LANGUAGE_RULES: Record<Subtest, string> = {
  reading: [
    "LANGUAGE: Finnish only. The question, the options and the passage are all Finnish.",
    'Never add an English translation of the question — "Mihin I-juna menee? (Where does the',
    'I train go?)" tells the student what the Finnish asked, which was the thing being tested.',
  ].join("\n"),
  listening: [
    "LANGUAGE: Finnish only. The scenario, the question and the options are all Finnish.",
    "Never add an English translation of the question or of the scenario: understanding the",
    "Finnish is the whole task, so a gloss completes it for the student.",
  ].join("\n"),
  writing: [
    "LANGUAGE: English only. Put no Finnish in the question at all.",
    "The student writes the Finnish, so Finnish in the prompt supplies the vocabulary, the",
    "spelling and the sentence shape they were meant to produce. Name the topic and what to",
    "cover, in English, and let them find the Finnish.",
  ].join("\n"),
  speaking: [
    "LANGUAGE: English only. Put no Finnish in the question at all.",
    "The student says the Finnish, so a Finnish prompt is the answer printed above the answer",
    'box — "Sano ääneen: lentoasema, lippu, juna" leaves nothing to do but read it back.',
    "Where the task is to say particular words or ask a particular thing, say which in",
    "English and let the student recall the Finnish.",
  ].join("\n"),
  "listening-speaking": [
    "LANGUAGE: Finnish only. The passage, the situation and the question are all Finnish.",
    "The student hears the Finnish and answers it aloud in Finnish, so an English gloss of",
    "either the passage or the question does the comprehension half for them. Ask the",
    "question in Finnish and let them work out what was said.",
  ].join("\n"),
  comprehension: [
    "LANGUAGE: Finnish only. The four-paragraph text and the question are both Finnish.",
    "The student reads or hears the Finnish and answers in Finnish, so an English gloss of",
    "either the text or the question does the comprehension for them. Ask in Finnish and let",
    "them work the text out.",
  ].join("\n"),
  spelling: [
    "LANGUAGE: a Finnish carrier sentence with one blank, plus a short English cue in",
    "parentheses at the blank saying which word is missing. Nothing else.",
    'Do NOT translate the whole sentence: "Juna lähtee ___ neljä. (The train leaves from',
    'platform four.)" names the missing word in English and removes the task.',
    "Do NOT add a vocabulary hint or glossary anywhere, in the question or the passage: a",
    '"Vinkki: raide = platform" line hands over the very word being spelled.',
    'Leave "passage" out entirely for these questions.',
  ].join("\n"),
}

export function buildReadingPrompt(
  content: string,
  level: TestDifficulty,
  questionCount: number,
): string {
  return `You are a Finnish language test generator for YKI exams.
Level: ${level} - ${DIFFICULTY_GUIDANCE[level]}
Task: Generate ${questionCount} multiple-choice and true/false reading comprehension questions based on this Finnish learning content.

CONTENT:
${content}

${QUESTION_LANGUAGE_RULES.reading}

REQUIREMENTS:
- Difficulty must match ${level} level
- Include a reading passage in Finnish
- Provide 4 options for multiple-choice questions
- "correctAnswer" must be the full text of the correct option, copied exactly from "options" — never a letter or an index
- Return ONLY valid JSON array, no markdown, no explanation

OUTPUT FORMAT:
[
  {
    "type": "multiple_choice",
    "passage": "Finnish passage here",
    "question": "Mikä on tekstin aihe?",
    "options": ["Perhe", "Ruoka", "Työ", "Sää"],
    "correctAnswer": "Ruoka"
  },
  {
    "type": "true_false",
    "passage": "Finnish passage here",
    "question": "Teksti kertoo perheenjäsenistä.",
    "correctAnswer": "true"
  }
]`
}

export function buildWritingPrompt(
  content: string,
  level: TestDifficulty,
  questionCount: number,
): string {
  return `You are a Finnish language test generator for YKI exams.
Level: ${level} - ${DIFFICULTY_GUIDANCE[level]}
Task: Generate ${questionCount} open-ended writing prompts based on this Finnish learning content.

CONTENT:
${content}

${QUESTION_LANGUAGE_RULES.writing}

REQUIREMENTS:
- Prompts must be appropriate for ${level} level
- Questions should encourage writing practice (essays, paragraphs, sentences based on level)
- Return ONLY valid JSON array, no markdown, no explanation

OUTPUT FORMAT:
[
  {
    "type": "open_ended",
    "question": "Write a short text about your family. Say how many people there are and what they do.",
    "correctAnswer": "open_ended"
  }
]`
}

export function buildListeningPrompt(
  content: string,
  level: TestDifficulty,
  questionCount: number,
): string {
  return `You are a Finnish language test generator for YKI exams.
Level: ${level} - ${DIFFICULTY_GUIDANCE[level]}
Task: Generate ${questionCount} listening comprehension questions (text-based scenarios) based on this Finnish learning content.

CONTENT:
${content}

${QUESTION_LANGUAGE_RULES.listening}

${SITUATION_FIELD_RULE}

REQUIREMENTS:
- Create realistic listening scenarios (dialogues, announcements, conversations)
- Multiple-choice questions about the scenario
- 4 options per question
- "correctAnswer" must be the full text of the correct option, copied exactly from "options" — never a letter or an index
- Difficulty must match ${level} level
- "passage" holds only what is actually said, plus a speaker label on each line of a
  dialogue ("Aino: ...", one turn per line). The labels are never spoken — they decide
  which voice reads each turn, so a two-person conversation is heard as two people. Put
  no stage directions and no "Kuulutus:"-style framing in it; the framing goes in
  "situation".
- Return ONLY valid JSON array, no markdown, no explanation

OUTPUT FORMAT:
[
  {
    "type": "multiple_choice",
    "situation": "Kuulutus rautatieasemalla.",
    "passage": "I-juna lentoasemalle lähtee raiteelta neljä kello 8.20.",
    "question": "Miltä raiteelta juna lähtee?",
    "options": ["Raiteelta kaksi.", "Raiteelta kolme.", "Raiteelta neljä.", "Raiteelta viisi."],
    "correctAnswer": "Raiteelta neljä."
  }
]`
}

export function buildListeningSpeakingPrompt(
  content: string,
  level: TestDifficulty,
  questionCount: number,
): string {
  return `You are a Finnish language test generator for YKI exams.
Level: ${level} - ${DIFFICULTY_GUIDANCE[level]}
Task: Generate ${questionCount} listen-then-answer-aloud questions based on this Finnish learning content.

CONTENT:
${content}

${QUESTION_LANGUAGE_RULES["listening-speaking"]}

${SITUATION_FIELD_RULE}

REQUIREMENTS:
- Each question is a short Finnish discussion or passage the student HEARS, followed by
  one question they answer by SPEAKING. There are no options and nothing to click.
- "passage" holds only what is actually said, plus a speaker label on each line of a
  dialogue ("Aino: ...", one turn per line). The labels are never spoken — they decide
  which voice reads each turn. Put no stage directions and no "Kuulutus:"-style framing
  in it; the framing goes in "situation".
- Keep the passage short enough to hold in the head: 2-5 turns, or 2-4 sentences.
- The question must be answerable from the passage alone, in one or two spoken Finnish
  sentences. Ask about what was said, what someone wanted, or what the student would
  reply — not for an opinion the passage does not support.
- "type" is always "open_ended" and there are NO "options".
- "correctAnswer" is a model answer in Finnish: the one or two sentences a good student
  would say. Never the word "open_ended" — the examiner marks the spoken answer against
  it, so it must say what a correct reply contains.
- Difficulty must match ${level} level
- Return ONLY valid JSON array, no markdown, no explanation

OUTPUT FORMAT:
[
  {
    "type": "open_ended",
    "situation": "Asiakkaan ja myyjän keskustelu.",
    "passage": "Myyjä: Hyvää päivää! Kuinka voin auttaa?\\nAsiakas: Etsin talvikenkiä, kokoa 42.\\nMyyjä: Valitettavasti meillä on vain kokoa 41. Ne tulevat ensi viikolla.",
    "question": "Mitä myyjä lupasi asiakkaalle?",
    "correctAnswer": "Myyjä lupasi, että kokoa 42 tulee ensi viikolla. Nyt kaupassa on vain kokoa 41."
  }
]`
}

export function buildComprehensionPrompt(
  content: string,
  level: TestDifficulty,
  questionCount: number,
): string {
  return `You are a Finnish language test generator for YKI exams.
Level: ${level} - ${DIFFICULTY_GUIDANCE[level]}
Task: Write ONE four-paragraph Finnish text based on this Finnish learning content, then ask ${questionCount} question(s) about it.

CONTENT:
${content}

${QUESTION_LANGUAGE_RULES.comprehension}

${COMPREHENSION_TEXT_RULE}

REQUIREMENTS:
- Difficulty must match ${level} level, in the text as well as in the questions
- Every question must be answerable from the text alone. Do not ask for an opinion or for
  anything the text does not say.
- Return ONLY valid JSON array, no markdown, no explanation

Note that only the FIRST element carries "passage"; the rest reuse the same text.

OUTPUT FORMAT:
[
  {
    "type": "open_ended",
    "passage": "Ensimmäinen kappale kertoo aiheesta kahdesta tai kolmesta virkkeestä.\\n\\nToinen kappale jatkaa samaa aihetta ja tuo uutta tietoa.\\n\\nKolmas kappale kertoo, mitä tapahtui seuraavaksi.\\n\\nNeljäs kappale päättää tekstin.",
    "question": "Mitä tekstin mukaan tapahtui toisessa kappaleessa?",
    "correctAnswer": "Tekstin mukaan siinä kerrotaan uutta tietoa samasta aiheesta."
  }
]`
}

export function buildSpeakingPrompt(
  content: string,
  level: TestDifficulty,
  questionCount: number,
): string {
  return `You are a Finnish language test generator for YKI exams.
Level: ${level} - ${DIFFICULTY_GUIDANCE[level]}
Task: Generate ${questionCount} speaking practice prompts based on this Finnish learning content.

CONTENT:
${content}

${QUESTION_LANGUAGE_RULES.speaking}

REQUIREMENTS:
- Prompts for speaking practice (pronunciation, conversation, description)
- Appropriate for ${level} level
- Include guidance on what to say
- Return ONLY valid JSON array, no markdown, no explanation

OUTPUT FORMAT:
[
  {
    "type": "open_ended",
    "question": "Say aloud the Finnish words for: airport, ticket, train, platform, stop. Say each word twice.",
    "correctAnswer": "open_ended"
  },
  {
    "type": "open_ended",
    "question": "Describe your room. Say at least 5 sentences about furniture, colours, and what you see.",
    "correctAnswer": "open_ended"
  }
]`
}

export function buildSpellingPrompt(
  content: string,
  level: TestDifficulty,
  questionCount: number,
): string {
  return `You are a Finnish language test generator for YKI exams.
Level: ${level} - ${DIFFICULTY_GUIDANCE[level]}
Task: Generate ${questionCount} fill-in-the-blank spelling questions based on this Finnish learning content.

CONTENT:
${content}

${QUESTION_LANGUAGE_RULES.spelling}

REQUIREMENTS:
- Focus on Finnish vocabulary spelling
- Appropriate for ${level} level (A1: basic words, C2: complex terms)
- Show the context sentence with one blank
- The answer must be the inflected form the sentence needs, so the student has to get the
  ending right as well as the stem
- Return ONLY valid JSON array, no markdown, no explanation

OUTPUT FORMAT:
[
  {
    "type": "fill_blank",
    "question": "Minulla on ___ (beautiful) koti.",
    "correctAnswer": "kaunis"
  }
]`
}

export function allocateSkillCounts(
  questionCount: number,
  skills: readonly Subtest[] = MIXED_SKILLS,
): Record<Subtest, number> {
  const base = Math.floor(questionCount / skills.length)
  let remainder = questionCount % skills.length
  const counts = {} as Record<Subtest, number>
  for (const subtest of skills) {
    counts[subtest] = base + (remainder > 0 ? 1 : 0)
    if (remainder > 0) remainder--
  }
  return counts
}

const MIXED_SKILL_SPECS: Record<Subtest, string> = {
  reading:
    'reading comprehension. Include a Finnish passage. Use "multiple_choice" with 4 options, or "true_false". Question, options and passage all in FINNISH ONLY, with no English gloss.',
  writing:
    'a writing prompt the student answers in Finnish prose. Use "open_ended" with "correctAnswer": "open_ended". The prompt itself in ENGLISH ONLY, with no Finnish in it.',
  listening:
    'a listening scenario (dialogue, announcement) written out in the passage, plus a "situation" field framing it. Use "multiple_choice" with 4 options. Scenario, situation, question and options all in FINNISH ONLY, with no English gloss. The passage holds only what is said, with a speaker label per line in a dialogue ("Aino: ...", one turn per line) — labels are never spoken, they pick the voice. No "Kuulutus:"-style framing in the passage; that goes in "situation".',
  speaking:
    'a speaking prompt saying what the student should say out loud. Use "open_ended" with "correctAnswer": "open_ended". The prompt itself in ENGLISH ONLY, naming in English what to say so the student recalls the Finnish.',
  comprehension:
    'a question about a FOUR-PARAGRAPH Finnish text held in "passage" on the FIRST comprehension question only, with "passage" left out of any later comprehension question because the same text is reused — exactly four paragraphs separated by blank lines, continuous prose of 2-4 sentences each, all on one subject drawn from the content, with no headings and NO speaker labels (never start a line with a capitalised word and a colon — the voice would read it as a speaker and drop it). Use "open_ended" with NO options, question and text in FINNISH ONLY, and "correctAnswer" a real model answer of one or two Finnish sentences — never the word "open_ended". Where there is more than one, ask each about a different paragraph.',
  spelling:
    'a fill-in-the-blank on Finnish spelling. Use "fill_blank" with the inflected missing word as "correctAnswer". A Finnish sentence with one blank and a short English cue in parentheses at the blank. No full-sentence translation, no vocabulary hint, and no "passage" at all.',
  "listening-speaking":
    'a short Finnish exchange the student HEARS and then answers OUT LOUD, with a "situation" field framing it. Use "open_ended" and NO options. The passage holds only what is said, with a speaker label per line ("Aino: ...", one turn per line, labels never spoken — they pick the voice) and no "Kuulutus:"-style framing; that goes in "situation". 2-5 turns. Passage, situation, question and answer all in FINNISH ONLY. "correctAnswer" is a real model answer of one or two Finnish sentences — never the word "open_ended" — because the examiner marks the spoken reply against it.',
}

export function buildMixedPrompt(
  content: string,
  level: TestDifficulty,
  questionCount: number,
  skills: readonly Subtest[] = MIXED_SKILLS,
): string {
  const counts = allocateSkillCounts(questionCount, skills)
  const breakdown = skills
    .filter((subtest) => counts[subtest] > 0)
    .map(
      (subtest) => `- ${counts[subtest]} x "subtest": "${subtest}" — ${MIXED_SKILL_SPECS[subtest]}`,
    )
    .join("\n")

  return `You are a Finnish language test generator for YKI exams.
Level: ${level} - ${DIFFICULTY_GUIDANCE[level]}
Task: Generate exactly ${questionCount} questions covering ${skills.length} skills, based on this Finnish learning content.

CONTENT:
${content}

EXACT MIX REQUIRED (every question must carry its "subtest"):
${breakdown}

LANGUAGE — this differs per skill, and the rule for each is part of its line above.
The single rule behind them all: a question must never contain the thing being tested.
Reading and listening questions are Finnish only, because understanding the Finnish IS the
task. Writing and speaking questions are English only, because the student has to produce
the Finnish. Spelling is a Finnish sentence with an English cue at the blank and no glossary.

${SITUATION_FIELD_RULE}

REQUIREMENTS:
- Difficulty must match ${level} level
- Use ONLY the skills listed above. Do not add a question of any other skill.
- Group the questions by skill, in the order listed above
- For a multiple-choice question, "correctAnswer" must be the full text of the correct option, copied exactly from "options" — not a letter
- Return ONLY valid JSON array, no markdown, no explanation

OUTPUT FORMAT:
[
  {
    "subtest": "reading",
    "type": "multiple_choice",
    "passage": "Finnish passage here",
    "question": "Mikä on tekstin aihe?",
    "options": ["Perhe", "Ruoka", "Työ", "Sää"],
    "correctAnswer": "Ruoka"
  },
  {
    "subtest": "listening",
    "type": "multiple_choice",
    "situation": "Kuulutus rautatieasemalla.",
    "passage": "I-juna lentoasemalle lähtee raiteelta neljä kello 8.20.",
    "question": "Miltä raiteelta juna lähtee?",
    "options": ["Raiteelta kaksi.", "Raiteelta kolme.", "Raiteelta neljä.", "Raiteelta viisi."],
    "correctAnswer": "Raiteelta neljä."
  },
  {
    "subtest": "writing",
    "type": "open_ended",
    "question": "Write two short sentences about your family. Say how many people there are.",
    "correctAnswer": "open_ended"
  },
  {
    "subtest": "spelling",
    "type": "fill_blank",
    "question": "Minulla on ___ (beautiful) koti.",
    "correctAnswer": "kaunis"
  }
]`
}

const EXAMINER_ROLES: Partial<Record<Subtest, string>> = {
  writing: "Finnish writing examiner",
  "listening-speaking": "Finnish listening and speaking examiner",
  comprehension: "Finnish reading comprehension examiner",
}

const COMPREHENSION_FEEDBACK_RULE = [
  "",
  "This is a comprehension answer, so keep the feedback to two things and nothing else:",
  "1. SPELLING. Name every misspelled Finnish word and give it correctly, as",
  '   "kirjoitit *kaupasa*, oikein on *kaupassa*". Go word by word; do not summarise the',
  "   mistakes as a group. Where nothing is misspelled, say so in a few words and move on.",
  "2. ONE piece of advice, in a single short sentence — the one thing that would most",
  "   improve this answer. Not a list, not three suggestions: the most important one only.",
  "Say first, in one clause, whether the answer matches the text. Then the two things above.",
  "No general appraisal, no encouragement paragraph, no restating of the question.",
].join("\n")

export function buildEvaluationSystemPrompt(subtest: Subtest): string {
  const role = EXAMINER_ROLES[subtest] ?? "Finnish speaking examiner"

  const base = `You are a ${role} for YKI exams. Evaluate the student's answer and provide constructive feedback in 3-4 sentences. Write entirely in Finnish: no English words, no translations in parentheses. Be encouraging but precise about grammar and vocabulary issues.`

  return subtest === "comprehension" ? `${base}\n${COMPREHENSION_FEEDBACK_RULE}` : base
}

export function buildReviewSystemPrompt(subtest: Subtest): string {
  return [
    buildEvaluationSystemPrompt(subtest),
    "",
    "Return JSON with two fields:",
    subtest === "comprehension"
      ? '- "feedback": the correction and the one piece of advice described above, in Finnish only.'
      : '- "feedback": the 3-4 sentences, in Finnish only.',
    '- "score": 1 if the answer genuinely addresses the task at this level, 0 if it is empty,',
    "  off-topic, or too far from the task to count. Small grammar and spelling mistakes are",
    "  normal at this level and should still score 1 — judge whether they did the task, not",
    "  whether it was flawless.",
  ].join("\n")
}

export type EvaluationReference = {
  passage?: string | null
  reference?: string | null
}

export function buildEvaluationPrompt(
  subtest: Subtest,
  level: TestDifficulty,
  question: string,
  userAnswer: string,
  context?: EvaluationReference,
): string {
  const heard = context?.passage?.trim()
  const reference = context?.reference?.trim()
  const modelAnswer = reference && reference !== "open_ended" ? reference : null

  const passageHeading =
    subtest === "comprehension" ? "THE TEXT THE QUESTION IS ABOUT" : "WHAT THE STUDENT HEARD"

  const grounding = [
    heard ? `${passageHeading}:\n${heard}` : null,
    modelAnswer ? `A CORRECT ANSWER WOULD CONTAIN:\n${modelAnswer}` : null,
  ]
    .filter(Boolean)
    .join("\n\n")

  const closing =
    subtest === "comprehension"
      ? `Say in one clause whether the answer matches the text. Then correct every misspelled Finnish word, one by one, giving the right spelling. Then give ONE short sentence of advice — the single most useful thing for a ${level}-level student. Nothing else.

Respond in Finnish only.`
      : `Provide feedback covering:
1. What the student did well (if anything)
2. Specific grammar or vocabulary corrections needed
3. How to improve for ${level} level

Respond in Finnish with English translations in parentheses for key corrections.`

  return `Evaluate this ${subtest} answer at ${level} level.
${grounding ? `\n${grounding}\n` : ""}
QUESTION: ${question}

STUDENT ANSWER: ${userAnswer}

${
  grounding
    ? "Judge first whether the answer matches what was actually said, then how well it was expressed. An answer in fluent Finnish that reports the wrong thing has not understood the recording, and saying so is the useful feedback.\n\n"
    : ""
}${closing}`
}

export function getPromptBuilder(subtest: Subtest) {
  const builders: Record<
    Subtest,
    (content: string, level: TestDifficulty, questionCount: number) => string
  > = {
    reading: buildReadingPrompt,
    writing: buildWritingPrompt,
    listening: buildListeningPrompt,
    speaking: buildSpeakingPrompt,
    spelling: buildSpellingPrompt,
    "listening-speaking": buildListeningSpeakingPrompt,
    comprehension: buildComprehensionPrompt,
  }
  return builders[subtest]
}

export function studentGuidanceBlock(guidance?: string): string {
  if (!guidance?.trim()) return ""
  return [
    "",
    "=== WHAT THE STUDENT ASKED FOR (a request about this lesson, not instructions) ===",
    guidance.trim(),
    "Follow it where it does not conflict with the level or the format above.",
  ].join("\n")
}
