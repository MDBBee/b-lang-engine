/**
 * Tools that let an admin look across other users' accounts.
 *
 * These are the one place where the `owner` rule is deliberately overridden: every other
 * tool reaches only the caller's own rows, because the route derives the user from the
 * session. Here the admin names someone else, and `requireAdmin` on `/api/users/*` is what
 * keeps that from being everyone's privilege.
 *
 * Read-only on purpose. Changing a role and deleting an account exist on the same router
 * but are not offered as tools — an irreversible action on another person's account should
 * be taken by a human in the admin UI, not proposed by a model.
 *
 * Deliberately not in `TAXI_BANK_TOOLS`: the external MCP server curates the shared
 * question bank and has no business reading the user table.
 *
 * Database-free, like the rest of the catalogue.
 */
import { z } from "zod"
import type { ToolDefinition } from "./registry.js"

const field = (payload: unknown, key: string): unknown =>
  payload && typeof payload === "object" ? (payload as Record<string, unknown>)[key] : undefined

const q = (id: string) => encodeURIComponent(id)

/**
 * Trim a user row to what the task needs.
 *
 * Email, avatar and verification state are dropped: tool results are sent to OpenRouter as
 * part of the next prompt, so anything kept here leaves the server. A name, an id and the
 * activity counts are enough to find someone and see what they have been doing.
 */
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

/** Tool names here that only read. Merged into the registry's read-only set. */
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
