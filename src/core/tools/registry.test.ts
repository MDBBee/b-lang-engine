import { describe, expect, it } from "vitest"
import {
  TAXI_BANK_TOOLS,
  allTools,
  findTool,
  isReadOnlyTool,
  toolAllowed,
  toolsForRole,
} from "./registry.js"
import { ADMIN_READ_ONLY, ADMIN_TOOLS } from "./admin-tools.js"
import { STUDENT_READ_ONLY, STUDENT_TOOLS } from "./student-tools.js"
import { ToolCallAccumulator, parseToolArguments, toolDeclarations } from "./chat-tools.js"

/**
 * These cover the tool catalogue's access policy and the streaming bookkeeping, both of
 * which are database-free on purpose — the MCP server imports this chain with no
 * DATABASE_URL, so the trust boundary stays testable without one.
 */

const READ_ONLY = [
  "list_sections",
  "list_questions",
  "list_questions_needing_review",
  "get_question",
  "get_section_sources",
  "find_duplicate_questions",
]
const WRITES = [
  "create_question",
  "generate_questions",
  "update_question",
  "generate_question_help",
  "mark_question_reviewed",
  "mark_questions_reviewed",
  "delete_question",
]

describe("tool access policy", () => {
  it("splits the catalogue into reads and writes with nothing left over", () => {
    const names = TAXI_BANK_TOOLS.map((tool) => tool.name)
    expect(new Set(names).size).toBe(names.length) // no duplicate tool names
    expect(names.filter(isReadOnlyTool).sort()).toEqual([...READ_ONLY].sort())
    expect(names.filter((name) => !isReadOnlyTool(name)).sort()).toEqual([...WRITES].sort())
  })

  it("offers a non-admin the student's own tools and nothing admin-only", () => {
    // A student may change their own rows, so being offered a mutating tool is correct
    // here; what must never appear is an admin tool over the shared bank.
    const offered = toolsForRole("user", { includeWrites: true })
    expect(offered.map((tool) => tool.name)).toEqual([
      "list_sections",
      ...STUDENT_TOOLS.map((tool) => tool.name),
    ])
    expect(offered.every((tool) => tool.access !== "admin")).toBe(true)
  })

  it("never offers an admin tool to a non-admin, whatever the role string", () => {
    // "Admin" and "admin " must fail too: toolAllowed matches the role exactly.
    for (const role of ["", "user", "owner", "Admin", "admin "]) {
      const offered = toolsForRole(role, { includeWrites: true })
      expect(offered.every((tool) => tool.access !== "admin")).toBe(true)
    }
  })

  it("keeps the cross-user admin tools admin-only and read-only", () => {
    // These are the one override of the owner rule, so a slip to "auth" or "owner" here
    // would hand every student a read over other people's accounts.
    const offeredToStudent = toolsForRole("user", { includeWrites: true }).map((tool) => tool.name)
    for (const tool of ADMIN_TOOLS) {
      expect(tool.access).toBe("admin")
      expect(isReadOnlyTool(tool.name)).toBe(true)
      expect(offeredToStudent).not.toContain(tool.name)
    }
  })

  it("keeps every student tool owner-level, with no name clashing the bank", () => {
    // A clash would silently resolve to the bank tool, which findTool reaches first —
    // an admin-only route called in place of the student's own.
    const bankNames = new Set(TAXI_BANK_TOOLS.map((tool) => tool.name))
    for (const tool of STUDENT_TOOLS) {
      expect(tool.access).toBe("owner")
      expect(bankNames.has(tool.name)).toBe(false)
    }

    const names = allTools().map((tool) => tool.name)
    expect(new Set(names).size).toBe(names.length)
  })

  it("offers an admin the whole catalogue, and only reads when writes are excluded", () => {
    expect(toolsForRole("admin", { includeWrites: true })).toHaveLength(allTools().length)
    expect(
      toolsForRole("admin", { includeWrites: false })
        .map((tool) => tool.name)
        .sort(),
    ).toEqual([...READ_ONLY, ...STUDENT_READ_ONLY, ...ADMIN_READ_ONLY].sort())
  })

  it("gates admin tools by exact role match", () => {
    expect(toolAllowed("admin", "admin")).toBe(true)
    expect(toolAllowed("admin", "user")).toBe(false)
    expect(toolAllowed("auth", "")).toBe(true)
    expect(toolAllowed("owner", "user")).toBe(true)
  })

  it("matches each tool's access to the guard on its own route", () => {
    expect(findTool("list_sections")?.access).toBe("auth")
    // The engine gates these two with requireAdmin; the catalogue must say so rather
    // than the engine being weakened to match an earlier note that called them "auth".
    expect(findTool("list_questions")?.access).toBe("admin")
    expect(findTool("get_section_sources")?.access).toBe("admin")
    expect(findTool("delete_question")?.access).toBe("admin")
    expect(findTool("nope")).toBeUndefined()
  })
})

describe("tool declarations", () => {
  it("converts every tool to a serialisable object schema", () => {
    const declarations = toolDeclarations(allTools())
    expect(declarations).toHaveLength(allTools().length)

    for (const declaration of declarations) {
      const parameters = declaration.function.parameters as Record<string, unknown>
      expect(parameters.type).toBe("object")
      expect(parameters).not.toHaveProperty("$schema")
      expect(declaration.function.description?.length ?? 0).toBeGreaterThan(0)
      expect(() => JSON.stringify(declaration)).not.toThrow()
    }
  })

  it("gives a no-argument tool an empty property set", () => {
    const [declaration] = toolDeclarations([findTool("list_sections")!])
    const parameters = declaration.function.parameters as Record<string, unknown>
    expect(parameters.properties).toEqual({})
  })
})

describe("streamed tool calls", () => {
  it("concatenates argument fragments and keeps the id and name", () => {
    const accumulator = new ToolCallAccumulator()
    accumulator.add([
      { index: 0, id: "call_1", function: { name: "list_questions", arguments: '{"sec' } },
    ])
    accumulator.add([{ index: 0, function: { arguments: 'tionId":"customer-service"}' } }])

    const [call] = accumulator.list()
    expect(call.id).toBe("call_1")
    expect(call.name).toBe("list_questions")
    expect(parseToolArguments(call)).toEqual({ sectionId: "customer-service" })
  })

  it("keeps parallel calls apart and in index order", () => {
    const accumulator = new ToolCallAccumulator()
    accumulator.add([{ index: 1, id: "b", function: { name: "second", arguments: "{}" } }])
    accumulator.add([{ index: 0, id: "a", function: { name: "first", arguments: "{}" } }])

    expect(accumulator.size).toBe(2)
    expect(accumulator.list().map((call) => call.name)).toEqual(["first", "second"])
  })

  it("treats empty arguments as no arguments and rejects non-objects", () => {
    expect(parseToolArguments({ id: "x", name: "list_sections", arguments: "" })).toEqual({})
    expect(parseToolArguments({ id: "x", name: "list_sections", arguments: "   " })).toEqual({})
    expect(() => parseToolArguments({ id: "x", name: "t", arguments: "[1,2]" })).toThrow()
    expect(() => parseToolArguments({ id: "x", name: "t", arguments: "{oops" })).toThrow()
  })

  it("ignores an absent tool_calls delta", () => {
    const accumulator = new ToolCallAccumulator()
    accumulator.add(undefined)
    expect(accumulator.list()).toEqual([])
  })
})
