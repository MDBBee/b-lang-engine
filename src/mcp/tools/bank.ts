import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js"
import { TAXI_BANK_TOOLS } from "../../core/tools/registry.js"
import { api } from "../http.js"
import { run } from "../results.js"

export function registerBankTools(server: McpServer): void {
  for (const tool of TAXI_BANK_TOOLS) {
    server.registerTool(
      tool.name,
      {
        title: tool.title,
        description: tool.description,
        ...(tool.inputSchema ? { inputSchema: tool.inputSchema } : {}),
      },
      run(async (args: Record<string, unknown>) => {
        const request = tool.request(args ?? {})
        const payload = await api<unknown>(request.path, {
          method: request.method,
          body: request.body,
        })
        return tool.extract ? tool.extract(payload, args ?? {}) : payload
      }),
    )
  }
}
