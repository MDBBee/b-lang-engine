import { z } from "zod"
import type OpenAI from "openai"
import type { ToolDefinition } from "./registry.js"

type JsonSchema = Record<string, unknown>

const emptyParameters = (): JsonSchema => ({
  type: "object",
  properties: {},
  additionalProperties: false,
})

function parametersFor(tool: ToolDefinition): JsonSchema {
  if (!tool.inputSchema) return emptyParameters()
  const schema = z.toJSONSchema(z.object(tool.inputSchema)) as JsonSchema
  delete schema.$schema
  return schema
}

export function toolDeclarations(
  tools: ToolDefinition[],
): OpenAI.Chat.Completions.ChatCompletionFunctionTool[] {
  return tools.map((tool) => ({
    type: "function",
    function: {
      name: tool.name,
      description: tool.description,
      parameters: parametersFor(tool),
    },
  }))
}

export type AccumulatedToolCall = { id: string; name: string; arguments: string }

export class ToolCallAccumulator {
  private byIndex = new Map<number, AccumulatedToolCall>()

  add(
    deltas:
      | { index: number; id?: string; function?: { name?: string; arguments?: string } }[]
      | undefined,
  ) {
    for (const delta of deltas ?? []) {
      const current = this.byIndex.get(delta.index) ?? { id: "", name: "", arguments: "" }
      this.byIndex.set(delta.index, {
        id: delta.id ?? current.id,
        name: delta.function?.name ?? current.name,
        arguments: current.arguments + (delta.function?.arguments ?? ""),
      })
    }
  }

  get size(): number {
    return this.byIndex.size
  }

  list(): AccumulatedToolCall[] {
    return [...this.byIndex.entries()]
      .sort(([left], [right]) => left - right)
      .map(([, call]) => call)
  }
}

export function parseToolArguments(call: AccumulatedToolCall): Record<string, unknown> {
  if (!call.arguments.trim()) return {}
  const parsed: unknown = JSON.parse(call.arguments)
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error(`${call.name} arguments must be a JSON object.`)
  }
  return parsed as Record<string, unknown>
}
