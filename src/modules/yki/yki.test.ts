import { describe, expect, it } from "vitest"
import {
  BLUEPRINT,
  cefrBelongsToLevel,
  needsAudio,
  nextPart,
  tasksPerAttempt,
} from "./blueprint.js"
import { contentSchemaFor, finishContent, itemCountsFor, modelSchemaFor } from "./content.js"
import { publicTask, type TaskSnapshot } from "./public-task.js"
import { scoreClosedItems } from "./grading.js"
import { YkiError } from "./errors.js"

const ID_A = "11111111-1111-4111-8111-111111111111"
const ID_B = "22222222-2222-4222-8222-222222222222"
const ID_C = "33333333-3333-4333-8333-333333333333"

const SECRET_ACCEPTED = "SENTINEL_ACCEPTED_ANSWER"
const SECRET_PARTNER_LINE = "SENTINEL_PARTNER_LINE"
const SECRET_CLOSING = "SENTINEL_CLOSING_LINE"
const SECRET_PASSAGE = "SENTINEL_LISTENING_PASSAGE"

function words(count: number): string {
  return Array.from({ length: count }, (_, i) => `sana${i}`).join(" ")
}

describe("blueprint", () => {
  it("draws 8 tasks for reading and for listening", () => {
    expect(tasksPerAttempt("reading")).toBe(8)
    expect(tasksPerAttempt("listening")).toBe(8)
  })

  it("draws 3 writing tasks and 9 speaking tasks", () => {
    expect(tasksPerAttempt("writing")).toBe(3)
    expect(tasksPerAttempt("speaking")).toBe(9)
  })

  it("keeps the drawn task types in order", () => {
    expect(BLUEPRINT.speaking.tasks.map((entry) => entry.taskType)).toEqual([
      "monologue",
      "dialogue",
      "situation",
      "opinion_talk",
    ])
  })

  it("gives speaking no time limit", () => {
    expect(BLUEPRINT.speaking.minutes).toBeNull()
    expect(BLUEPRINT.reading.minutes).toBe(60)
  })

  it("walks the four parts in the official order", () => {
    expect(nextPart([])).toBe("listening")
    expect(nextPart(["listening"])).toBe("speaking")
    expect(nextPart(["listening", "speaking"])).toBe("reading")
    expect(nextPart(["listening", "speaking", "reading"])).toBe("writing")
    expect(nextPart(["writing", "reading", "speaking", "listening"])).toBeNull()
  })

  it("ties each CEFR tag to its level", () => {
    expect(cefrBelongsToLevel("intermediate", "B1")).toBe(true)
    expect(cefrBelongsToLevel("intermediate", "C1")).toBe(false)
  })

  it("knows which tasks need audio", () => {
    expect(needsAudio("listening", "true_false")).toBe(true)
    expect(needsAudio("speaking", "dialogue")).toBe(true)
    expect(needsAudio("speaking", "situation")).toBe(false)
    expect(needsAudio("reading", "true_false")).toBe(false)
  })
})

describe("contentSchemaFor", () => {
  it("refuses a task type that does not belong to the part", () => {
    expect(() => contentSchemaFor("intermediate", "reading", "dialogue")).toThrow(YkiError)
    expect(() => contentSchemaFor("intermediate", "writing", "true_false")).toThrow(YkiError)
    expect(() => contentSchemaFor("intermediate", "writing", "monologue")).toThrow(YkiError)
    expect(() => contentSchemaFor("intermediate", "speaking", "informal_message")).toThrow(YkiError)
    expect(() => contentSchemaFor("intermediate", "listening", "opinion_text")).toThrow(YkiError)
  })

  it("refuses the same bad pairs for the model schema", () => {
    expect(() => modelSchemaFor("writing", "monologue")).toThrow(YkiError)
    expect(() => modelSchemaFor("speaking", "informal_message")).toThrow(YkiError)
  })

  it("accepts a valid reading text and refuses too short a passage", () => {
    const schema = contentSchemaFor("intermediate", "reading", "true_false")
    const items = [ID_A, ID_B, ID_C, ID_A, ID_B].map((id) => ({
      id,
      statement: "Väite.",
      answer: true,
    }))

    expect(schema.safeParse({ passage: words(60), items }).success).toBe(true)
    expect(schema.safeParse({ passage: words(10), items }).success).toBe(false)
  })

  it("accepts a valid listening audio task and refuses four segments", () => {
    const schema = contentSchemaFor("intermediate", "listening", "multiple_choice")
    const segment = {
      passage: "Aino: Hei.",
      answerSeconds: 20,
      items: [{ id: ID_A, question: "Missä?", options: ["a", "b", "c"], answerIndex: 1 }],
    }

    expect(schema.safeParse({ situation: "Kuulutus.", segments: [segment] }).success).toBe(true)
    expect(
      schema.safeParse({ situation: "Kuulutus.", segments: [segment, segment, segment, segment] })
        .success,
    ).toBe(false)
  })

  it("accepts a valid message and refuses three points", () => {
    const schema = contentSchemaFor("intermediate", "writing", "informal_message")
    expect(
      schema.safeParse({ prompt: "Kirjoita.", points: ["a", "b", "c", "d"], minWords: 40 }).success,
    ).toBe(true)
    expect(
      schema.safeParse({ prompt: "Kirjoita.", points: ["a", "b", "c"], minWords: 40 }).success,
    ).toBe(false)
  })

  it("accepts a valid opinion text and refuses one topic", () => {
    const schema = contentSchemaFor("intermediate", "writing", "opinion_text")
    const topic = { title: "Asuminen", questions: ["a", "b", "c"] }
    expect(schema.safeParse({ topics: [topic, topic], minWords: 70 }).success).toBe(true)
    expect(schema.safeParse({ topics: [topic], minWords: 70 }).success).toBe(false)
  })

  it("accepts a valid monologue and refuses four questions", () => {
    const schema = contentSchemaFor("intermediate", "speaking", "monologue")
    const base = { topic: "Työ", prepSeconds: 60, speakSeconds: 90 }
    expect(schema.safeParse({ ...base, questions: ["a", "b", "c", "d", "e"] }).success).toBe(true)
    expect(schema.safeParse({ ...base, questions: ["a", "b", "c", "d"] }).success).toBe(false)
  })

  it("accepts a valid dialogue and refuses a lowercase partner", () => {
    const schema = contentSchemaFor("intermediate", "speaking", "dialogue")
    const turns = Array.from({ length: 6 }, () => ({
      partnerLine: "Aino: Hei.",
      instruction: "Vastaa.",
      speakSeconds: 15,
    }))
    const base = { title: "Kaupassa", scene: "Olet kaupassa.", turns, closingLine: "Aino: Kiitos." }

    expect(schema.safeParse({ ...base, partner: "Aino" }).success).toBe(true)
    expect(schema.safeParse({ ...base, partner: "aino" }).success).toBe(false)
  })

  it("accepts a valid situation and refuses 45 speaking seconds", () => {
    const schema = contentSchemaFor("intermediate", "speaking", "situation")
    expect(schema.safeParse({ prompt: "Pyydä apua.", speakSeconds: 25 }).success).toBe(true)
    expect(schema.safeParse({ prompt: "Pyydä apua.", speakSeconds: 45 }).success).toBe(false)
  })

  it("accepts a valid opinion talk and refuses four questions in a topic", () => {
    const schema = contentSchemaFor("intermediate", "speaking", "opinion_talk")
    const good = { title: "Media", questions: ["a", "b", "c", "d", "e"] }
    const short = { title: "Media", questions: ["a", "b", "c", "d"] }
    const fixed = { prepSeconds: 120, speakSeconds: 120 }

    expect(schema.safeParse({ topics: [good, good], ...fixed }).success).toBe(true)
    expect(schema.safeParse({ topics: [short, short], ...fixed }).success).toBe(false)
  })
})

describe("exam levels", () => {
  const reading = (count: number) => ({
    passage: words(count),
    items: Array.from({ length: 5 }, () => ({ id: ID_A, statement: "Väite", answer: true })),
  })

  it("holds each level to its own passage length", () => {
    expect(contentSchemaFor("basic", "reading", "true_false").safeParse(reading(30)).success).toBe(
      true,
    )
    expect(
      contentSchemaFor("intermediate", "reading", "true_false").safeParse(reading(30)).success,
    ).toBe(false)
    expect(
      contentSchemaFor("advanced", "reading", "true_false").safeParse(reading(300)).success,
    ).toBe(true)
  })

  it("asks for longer writing at a higher level", () => {
    const output = { prompt: "p", points: [] }
    expect(finishContent("basic", "writing", "formal_message", output)).toMatchObject({
      minWords: 20,
    })
    expect(finishContent("advanced", "writing", "formal_message", output)).toMatchObject({
      minWords: 80,
    })
  })
})

describe("finishContent", () => {
  it("gives every reading item an id the model did not supply", () => {
    const output = modelSchemaFor("reading", "short_answer").parse({
      passage: words(60),
      items: [{ question: "Mitä?", acceptedAnswers: ["kissa"], points: 1 }],
    })
    const finished = finishContent("intermediate", "reading", "short_answer", output) as {
      items: { id: string }[]
    }

    expect(finished.items[0]!.id).toMatch(/^[0-9a-f-]{36}$/)
  })

  it("gives every listening item in every segment an id", () => {
    const finished = finishContent("intermediate", "listening", "true_false", {
      situation: "Kuulutus.",
      segments: [
        { passage: "a", answerSeconds: 20, items: [{ statement: "x", answer: true }] },
        { passage: "b", answerSeconds: 20, items: [{ statement: "y", answer: false }] },
      ],
    }) as { segments: { items: { id: string }[] }[] }

    const ids = finished.segments.flatMap((segment) => segment.items.map((item) => item.id))
    expect(new Set(ids).size).toBe(2)
  })

  it("sets the fixed values the model never writes", () => {
    expect(
      finishContent("intermediate", "writing", "informal_message", { prompt: "p", points: [] }),
    ).toMatchObject({
      minWords: 40,
    })
    expect(finishContent("intermediate", "writing", "opinion_text", { topics: [] })).toMatchObject({
      minWords: 70,
    })
    expect(
      finishContent("intermediate", "speaking", "monologue", { topic: "t", questions: [] }),
    ).toMatchObject({
      prepSeconds: 60,
      speakSeconds: 90,
    })
    expect(finishContent("intermediate", "speaking", "opinion_talk", { topics: [] })).toMatchObject(
      {
        prepSeconds: 120,
        speakSeconds: 120,
      },
    )
  })

  it("leaves a dialogue and a situation alone", () => {
    const dialogue = { title: "t", scene: "s", partner: "Aino", turns: [], closingLine: "c" }
    expect(finishContent("intermediate", "speaking", "dialogue", dialogue)).toEqual(dialogue)
    expect(
      finishContent("intermediate", "speaking", "situation", { prompt: "p", speakSeconds: 25 }),
    ).toEqual({
      prompt: "p",
      speakSeconds: 25,
    })
  })
})

const readingTask: TaskSnapshot = {
  id: ID_A,
  level: "intermediate",
  part: "reading",
  taskType: "short_answer",
  cefr: "B1",
  topic: "asuminen",
  title: "Vuokra-asunto",
  content: {
    passage: words(60),
    items: [{ id: ID_B, question: "Mitä?", acceptedAnswers: [SECRET_ACCEPTED], points: 2 }],
  },
  audioKeys: null,
}

const listeningTask: TaskSnapshot = {
  id: ID_B,
  level: "intermediate",
  part: "listening",
  taskType: "multiple_choice",
  cefr: "B1",
  topic: "liikenne",
  title: "Kuulutus asemalla",
  content: {
    situation: "Kuulutus rautatieasemalla.",
    segments: [
      {
        passage: SECRET_PASSAGE,
        answerSeconds: 25,
        items: [{ id: ID_C, question: "Mihin?", options: ["a", "b", "c"], answerIndex: 2 }],
      },
    ],
  },
  audioKeys: ["yki/secret-audio-key.wav"],
}

const dialogueTask: TaskSnapshot = {
  id: ID_C,
  level: "intermediate",
  part: "speaking",
  taskType: "dialogue",
  cefr: "B1",
  topic: "palvelut",
  title: "Apteekissa",
  content: {
    title: "Apteekissa",
    scene: "Olet apteekissa.",
    partner: "Aino",
    turns: [{ partnerLine: SECRET_PARTNER_LINE, instruction: "Kerro oireesi.", speakSeconds: 15 }],
    closingLine: SECRET_CLOSING,
  },
  audioKeys: ["yki/secret-dialogue-key.wav"],
}

describe("publicTask", () => {
  it("hides the accepted answers of a reading task", () => {
    const json = JSON.stringify(publicTask(readingTask))
    expect(json).not.toContain(SECRET_ACCEPTED)
    expect(json).not.toContain('"acceptedAnswers"')
    expect(json).toContain("Mitä?")
  })

  it("hides the listening passage, the answer index and the audio keys", () => {
    const json = JSON.stringify(publicTask(listeningTask))
    expect(json).not.toContain(SECRET_PASSAGE)
    expect(json).not.toContain('"passage"')
    expect(json).not.toContain('"answerIndex"')
    expect(json).not.toContain('"audioKeys"')
    expect(json).not.toContain("secret-audio-key")
    expect(json).toContain("Kuulutus rautatieasemalla.")
    expect(json).toContain('"answerSeconds"')
  })

  it("hides the partner lines and the closing line of a dialogue", () => {
    const json = JSON.stringify(publicTask(dialogueTask))
    expect(json).not.toContain(SECRET_PARTNER_LINE)
    expect(json).not.toContain(SECRET_CLOSING)
    expect(json).not.toContain('"partnerLine"')
    expect(json).not.toContain('"closingLine"')
    expect(json).not.toContain("secret-dialogue-key")
    expect(json).toContain("Kerro oireesi.")
  })

  it("hides a true or false answer", () => {
    const json = JSON.stringify(
      publicTask({
        ...readingTask,
        taskType: "true_false",
        content: {
          passage: words(60),
          items: [{ id: ID_B, statement: "Väite.", answer: true }],
        },
      }),
    )
    expect(json).not.toContain('"answer"')
    expect(json).toContain("Väite.")
  })
})

describe("scoreClosedItems", () => {
  const trueFalse: TaskSnapshot = {
    ...readingTask,
    taskType: "true_false",
    content: {
      passage: words(60),
      items: [
        { id: ID_A, statement: "a", answer: true },
        { id: ID_B, statement: "b", answer: false },
        { id: ID_C, statement: "c", answer: true },
      ],
    },
  }

  it("counts right, wrong and unanswered", () => {
    const score = scoreClosedItems([trueFalse], { [ID_A]: true, [ID_B]: true })

    expect(score.total).toBe(3)
    expect(score.correct).toBe(1)
    expect(score.items.map((item) => item.answered)).toEqual([true, true, false])
    expect(score.items.map((item) => item.correct)).toEqual([true, false, false])
  })

  it("treats a false answer as answered, not as missing", () => {
    const score = scoreClosedItems([trueFalse], { [ID_B]: false })
    expect(score.items[1]).toMatchObject({ answered: true, correct: true })
  })

  it("treats index 0 as answered, not as missing", () => {
    const task: TaskSnapshot = {
      ...readingTask,
      taskType: "multiple_choice",
      content: {
        passage: words(60),
        items: [{ id: ID_A, question: "q", options: ["a", "b", "c"], answerIndex: 0 }],
      },
    }
    expect(scoreClosedItems([task], { [ID_A]: 0 }).items[0]).toMatchObject({
      answered: true,
      correct: true,
    })
  })

  it("flattens listening segments", () => {
    const score = scoreClosedItems([listeningTask], { [ID_C]: 2 })
    expect(score).toMatchObject({ total: 1, correct: 1, percentage: 100 })
  })

  it("ignores short answers, which the model grades", () => {
    expect(scoreClosedItems([readingTask], {}).total).toBe(0)
  })

  it("reports a percentage of 0 with nothing to score", () => {
    expect(scoreClosedItems([], {})).toMatchObject({ total: 0, correct: 0, percentage: 0 })
  })
})

describe("itemCountsFor", () => {
  it("gives the reading counts the stored schema enforces", () => {
    expect(itemCountsFor("reading", "true_false")).toEqual([5, 6])
    expect(itemCountsFor("reading", "multiple_choice")).toEqual([4, 5])
    expect(itemCountsFor("reading", "short_answer")).toEqual([2, 4])
  })

  it("gives the smaller per-segment listening counts", () => {
    expect(itemCountsFor("listening", "true_false")).toEqual([1, 3])
    expect(itemCountsFor("listening", "multiple_choice")).toEqual([1, 2])
    expect(itemCountsFor("listening", "short_answer")).toEqual([1, 2])
  })

  it("has no counts for writing or speaking", () => {
    expect(itemCountsFor("writing", "informal_message")).toBeUndefined()
    expect(itemCountsFor("speaking", "dialogue")).toBeUndefined()
  })
})
