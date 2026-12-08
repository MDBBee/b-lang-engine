export class TaxiExamError extends Error {
  constructor(
    message: string,
    public status: number = 400,
    public code: string = "TAXI_EXAM_ERROR",
  ) {
    super(message)
    this.name = "TaxiExamError"
  }
}

export class TaxiExamGenerationError extends TaxiExamError {
  constructor(message: string) {
    super(message, 500, "GENERATION_FAILED")
  }
}

export class TaxiExamSourceEvidenceError extends Error {
  constructor(message = "A generated question cited source evidence that could not be verified.") {
    super(message)
    this.name = "TaxiExamSourceEvidenceError"
  }
}
