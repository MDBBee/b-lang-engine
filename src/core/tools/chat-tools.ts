/**
 * Bridge between the tool catalogue and the chat completions API: declare tools to a
 * model, and reassemble the tool calls it streams back as deltas.
 *
 * Kept apart from the loop itself so the streaming bookkeeping is testable on its own.
 */
import { z } from "zod"
import type OpenAI from "openai"
import type { ToolDefinition } from "./registry.js"

type JsonSchema = Record<string, unknown>

const emptyParameters = (): JsonSchema => ({
  type: "object",
  properties: {},
  additionalProperties: false,
})

/** JSON Schema for one tool's arguments; a no-argument tool gets an empty object. */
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

/**
 * Collects `delta.tool_calls` fragments into whole calls. The arguments arrive as a
 * stream of string pieces keyed by index, so they are concatenated, never replaced.
 */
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

/** Parse a streamed arguments string. Malformed JSON is a tool error, not a crash. */
export function parseToolArguments(call: AccumulatedToolCall): Record<string, unknown> {
  if (!call.arguments.trim()) return {}
  const parsed: unknown = JSON.parse(call.arguments)
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error(`${call.name} arguments must be a JSON object.`)
  }
  return parsed as Record<string, unknown>
}
