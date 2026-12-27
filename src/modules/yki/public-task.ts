import type { YkiPart, YkiTaskType } from "./blueprint.js"

export type TaskSnapshot = {
  id: string
  level: string
  part: YkiPart
  taskType: YkiTaskType
  cefr: string
  topic: string
  title: string
  content: Record<string, unknown>
  audioKeys?: string[] | null
}

type Item = Record<string, unknown>

function publicItem(taskType: YkiTaskType, item: Item): Item {
  switch (taskType) {
    case "true_false":
      return { id: item.id, statement: item.statement }
    case "multiple_choice":
      return { id: item.id, question: item.question, options: item.options }
    default:
      return { id: item.id, question: item.question, points: item.points }
  }
}

function publicContent(part: YkiPart, taskType: YkiTaskType, content: Item): Item {
  if (part === "reading") {
    return {
      passage: content.passage,
      items: (content.items as Item[]).map((item) => publicItem(taskType, item)),
    }
  }

  if (part === "listening") {
    return {
      situation: content.situation,
      segments: (content.segments as Item[]).map((segment) => ({
        answerSeconds: segment.answerSeconds,
        items: (segment.items as Item[]).map((item) => publicItem(taskType, item)),
      })),
    }
  }

  switch (taskType) {
    case "informal_message":
    case "formal_message":
      return { prompt: content.prompt, points: content.points, minWords: content.minWords }
    case "opinion_text":
      return { topics: content.topics, minWords: content.minWords }
    case "monologue":
      return {
        topic: content.topic,
        questions: content.questions,
        prepSeconds: content.prepSeconds,
        speakSeconds: content.speakSeconds,
      }
    case "dialogue":
      return {
        title: content.title,
        scene: content.scene,
        partner: content.partner,
        turns: (content.turns as Item[]).map((turn) => ({
          instruction: turn.instruction,
          speakSeconds: turn.speakSeconds,
        })),
      }
    case "situation":
      return { prompt: content.prompt, speakSeconds: content.speakSeconds }
    default:
      return {
        topics: content.topics,
        prepSeconds: content.prepSeconds,
        speakSeconds: content.speakSeconds,
      }
  }
}

export function publicTask(task: TaskSnapshot) {
  return {
    id: task.id,
    level: task.level,
    part: task.part,
    taskType: task.taskType,
    cefr: task.cefr,
    topic: task.topic,
    title: task.title,
    content: publicContent(task.part, task.taskType, task.content),
  }
}
