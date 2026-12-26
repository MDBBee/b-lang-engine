export class QuestionCounter {
  private depth = 0
  private inString = false
  private escaped = false
  private completed = 0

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
