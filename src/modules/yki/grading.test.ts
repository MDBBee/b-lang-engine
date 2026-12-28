import { describe, expect, it } from "vitest"
import { clampPoints, emptyTaskFeedback, openAnswers, shortAnswerRequests } from "./grading.js"
import type { TaskSnapshot } from "./public-task.js"

const ID_A = "11111111-1111-4111-8111-111111111111"
const ID_B = "22222222-2222-4222-8222-222222222222"
const ID_C = "33333333-3333-4333-8333-333333333333"

const writingTask: TaskSnapshot = {
  id: ID_A,
  level: "intermediate",
  part: "writing",
  taskType: "informal_message",
  cefr: "B1",
  topic: "housing",
  title: "Viesti ystävälle",
  content: { prompt: "Kirjoita ystävälle.", points: ["a", "b", "c", "d"], minWords: 40 },
}

const opinionTask: TaskSnapshot = {
  ...writingTask,
  id: ID_B,
  taskType: "opinion_text",
  content: {
    topics: [
      { title: "Kaupunki", questions: ["a", "b", "c"] },
      { title: "Maaseutu", questions: ["a", "b", "c"] },
    ],
    minWords: 70,
  },
}

const dialogueTask: TaskSnapshot = {
  id: ID_C,
  level: "intermediate",
  part: "speaking",
  taskType: "dialogue",
  cefr: "B1",
  topic: "services",
  title: "Apteekissa",
  content: {
    title: "Apteekissa",
    scene: "Olet apteekissa.",
    partner: "Aino",
    turns: [
      { partnerLine: "Aino: Hei.", instruction: "Tervehdi.", speakSeconds: 15 },
      { partnerLine: "Aino: Mikä on?", instruction: "Kerro oireesi.", speakSeconds: 15 },
    ],
    closingLine: "Aino: Kiitos.",
  },
}

const shortAnswerTask: TaskSnapshot = {
  id: ID_A,
  level: "intermediate",
  part: "reading",
  taskType: "short_answer",
  cefr: "B1",
  topic: "work",
  title: "Työpaikka",
  content: {
    passage: "x",
    items: [
      { id: ID_B, question: "Missä?", acceptedAnswers: ["toimistossa"], points: 1 },
      { id: ID_C, question: "Milloin?", acceptedAnswers: ["maanantaina"], points: 2 },
    ],
  },
}

describe("openAnswers", () => {
  it("never sends an unanswered task to the model", () => {
    const { answered, empty } = openAnswers([writingTask], {})
    expect(answered).toEqual([])
    expect(empty).toEqual([ID_A])
  })

  it("treats whitespace as no answer at all", () => {
    const { answered, empty } = openAnswers([writingTask], { [ID_A]: { text: "   \n  " } })
    expect(answered).toEqual([])
    expect(empty).toEqual([ID_A])
  })

  it("sends an answered task with its text", () => {
    const { answered, empty } = openAnswers([writingTask], {
      [ID_A]: { text: "Hei! Mitä kuuluu?" },
    })
    expect(empty).toEqual([])
    expect(answered).toHaveLength(1)
    expect(answered[0]).toMatchObject({ taskId: ID_A, answer: "Hei! Mitä kuuluu?" })
  })

  it("names the topic the learner chose", () => {
    const { answered } = openAnswers([opinionTask], {
      [ID_B]: { topicIndex: 1, text: "Maaseudulla on rauhallista." },
    })
    expect(answered[0]!.prompt).toContain("Maaseutu")
  })

  it("joins a dialogue's turns and leaves the unanswered ones out", () => {
    const { answered } = openAnswers([dialogueTask], {
      [`${ID_C}:1`]: { transcript: "Minulla on päänsärky." },
    })
    expect(answered).toHaveLength(1)
    expect(answered[0]!.answer).toContain("Kerro oireesi.")
    expect(answered[0]!.answer).toContain("Minulla on päänsärky.")
    expect(answered[0]!.answer).not.toContain("Tervehdi.")
  })

  it("counts a dialogue with no transcript at all as empty", () => {
    const { answered, empty } = openAnswers([dialogueTask], {})
    expect(answered).toEqual([])
    expect(empty).toEqual([ID_C])
  })

  it("ignores reading and listening tasks", () => {
    expect(openAnswers([shortAnswerTask], { [ID_B]: "toimistossa" }).answered).toEqual([])
  })
})

describe("shortAnswerRequests", () => {
  it("never sends an unanswered item to the model", () => {
    expect(shortAnswerRequests([shortAnswerTask], {})).toEqual([])
  })

  it("never sends a whitespace-only answer", () => {
    expect(shortAnswerRequests([shortAnswerTask], { [ID_B]: "   " })).toEqual([])
  })

  it("sends an answered item with its accepted answers and maximum points", () => {
    const requests = shortAnswerRequests([shortAnswerTask], { [ID_C]: "maanantaina" })
    expect(requests).toHaveLength(1)
    expect(requests[0]).toMatchObject({
      itemId: ID_C,
      acceptedAnswers: ["maanantaina"],
      points: 2,
      answer: "maanantaina",
    })
  })

  it("flattens listening segments", () => {
    const listening: TaskSnapshot = {
      ...shortAnswerTask,
      part: "listening",
      content: {
        situation: "Kuulutus.",
        segments: [
          {
            passage: "x",
            answerSeconds: 20,
            items: [{ id: ID_B, question: "Missä?", acceptedAnswers: ["asemalla"], points: 1 }],
          },
        ],
      },
    }
    expect(shortAnswerRequests([listening], { [ID_B]: "asemalla" })).toHaveLength(1)
  })
})

describe("clampPoints", () => {
  it("never awards more than the item is worth", () => {
    expect(clampPoints(9, 2)).toBe(2)
  })

  it("never awards less than zero", () => {
    expect(clampPoints(-3, 2)).toBe(0)
  })

  it("rounds a fractional award", () => {
    expect(clampPoints(1.6, 2)).toBe(2)
  })

  it("treats a missing number as zero", () => {
    expect(clampPoints(Number.NaN, 2)).toBe(0)
  })
})

describe("emptyTaskFeedback", () => {
  it("is the lowest estimate given and is written by the code, not the model", () => {
    expect(emptyTaskFeedback(ID_A, "below-3")).toMatchObject({
      taskId: ID_A,
      estimatedLevel: "below-3",
      corrections: [],
      strengths: [],
    })
  })
})
