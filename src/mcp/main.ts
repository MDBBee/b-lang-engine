import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js"
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js"
import { ENGINE_URL } from "./config.js"
import { restoreSession } from "./device-login.js"
import { registerAuthTools } from "./tools/auth.js"
import { registerBankTools } from "./tools/bank.js"

const server = new McpServer({ name: "b-lang-taxi-bank", version: "2.0.0" })

registerAuthTools(server)
registerBankTools(server)

await restoreSession()
await server.connect(new StdioServerTransport())
console.error(
  `[mcp] b-lang-taxi-bank ready (engine ${ENGINE_URL}); admin approval is requested automatically on first use`,
)
