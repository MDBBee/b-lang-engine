import { z } from "zod"
import type { ToolDefinition } from "./registry.js"
import { field, q } from "./helpers.js"

function publicUser(row: unknown): unknown {
  if (!row || typeof row !== "object") return row
  const user = row as Record<string, unknown>
  return {
    id: user.id,
    name: user.name,
    role: user.role,
    createdAt: user.createdAt,
    ...(user.activity === undefined ? {} : { activity: user.activity }),
  }
}

export const ADMIN_READ_ONLY = ["find_users", "list_user_tests"] as const

export const ADMIN_TOOLS: ToolDefinition[] = [
  {
    name: "find_users",
    title: "Find users",
    access: "admin",
    description: [
      "Find registered users by name, with how much each has done: lectures, notes, saved words,",
      "tests started and completed, taxi-exam sets and attempts.",
      "Pass q to search by name — without it this returns every user, which is rarely what you want.",
      "Use the id it returns with list_user_tests.",
    ].join(" "),
    inputSchema: { q: z.string().trim().max(200).optional() },
    request: (args) => ({
      method: "GET",
      path: `/api/users${args.q ? `?q=${encodeURIComponent(args.q as string)}` : ""}`,
    }),
    extract: (payload) => {
      const users = field(payload, "users")
      return Array.isArray(users) ? users.map(publicUser) : users
    },
  },
  {
    name: "list_user_tests",
    title: "List another user's tests",
    access: "admin",
    description: [
      "The test sessions one user has started, newest first, with level, subtest, status, score",
      "and when they started and finished. Find the user id with find_users first.",
      "This reads someone else's work, so only use it when the admin asked about that person.",
    ].join(" "),
    inputSchema: { userId: z.string().min(1) },
    request: (args) => ({ method: "GET", path: `/api/users/${q(args.userId as string)}/tests` }),
    extract: (payload) => ({
      user: publicUser(field(payload, "user")),
      tests: field(payload, "tests"),
    }),
  },
]
