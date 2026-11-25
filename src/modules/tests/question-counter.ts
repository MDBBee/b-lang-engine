/**
 * Counts finished question objects in a partially received JSON array.
 *
 * Test generation is one model call that answers with an array, so the only way the
 * student sees real progress rather than a spinner is to count the objects as the text
 * arrives. Feed it every chunk; it reports how many array elements have closed so far.
 *
 * Braces inside strings are ignored, because a Finnish passage may well contain one.
 */
export class QuestionCounter {
  private depth = 0
  private inString = false
  private escaped = false
  private completed = 0

  /** Reads one chunk and returns the running total of closed objects. */
  push(chunk: string): number {
    for (const char of chunk) {
      if (this.escaped) {
        this.escaped = false
        continue
      }
      if (this.inString) {
        if (char === "\\") this.escaped = true
        else if (char === '"') this.inString = false
        continue
      }
      if (char === '"') this.inString = true
      else if (char === "{") this.depth += 1
      else if (char === "}") {
        this.depth -= 1
        if (this.depth === 0) this.completed += 1
      }
    }
    return this.completed
  }

  get count(): number {
    return this.completed
  }
}
