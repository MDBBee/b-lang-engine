export class ToolError extends Error {
  constructor(
    message: string,
    public code: string,
  ) {
    super(message)
  }
}

export function asJson(result: unknown) {
  return { content: [{ type: "text" as const, text: JSON.stringify(result, null, 2) }] }
}

export function asError(error: unknown) {
  const code = error instanceof ToolError ? error.code : "INTERNAL_ERROR"
  const message = error instanceof Error ? error.message : String(error)
  return {
    isError: true,
    content: [{ type: "text" as const, text: JSON.stringify({ error: message, code }, null, 2) }],
  }
}

export function run<A>(body: (args: A) => Promise<unknown>) {
  return async (args: A) => {
    try {
      return asJson(await body(args))
    } catch (error) {
      return asError(error)
    }
  }
}
