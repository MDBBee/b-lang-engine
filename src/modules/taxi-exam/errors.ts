export class TaxiExamError extends Error {
  constructor(
    message: string,
    public status: number = 400,
    public code: string = "TAXI_EXAM_ERROR",
  ) {
    super(message);
    this.name = "TaxiExamError";
  }
}

export class TaxiExamGenerationError extends TaxiExamError {
  constructor(message: string) {
    super(message, 500, "GENERATION_FAILED");
  }
}

export class TaxiExamSourceEvidenceError extends Error {
  constructor(message = "A generated question cited source evidence that could not be verified.") {
    super(message);
    this.name = "TaxiExamSourceEvidenceError";
  }
}

export class TaxiExamValidationError extends TaxiExamError {
  constructor(message: string) {
    super(message, 400, "VALIDATION_ERROR");
  }
}

export class TaxiExamNotFoundError extends TaxiExamError {
  constructor(message: string = "Taxi exam set not found") {
    super(message, 404, "NOT_FOUND");
  }
}

export class TaxiExamUnauthorizedError extends TaxiExamError {
  constructor(message: string = "Unauthorized access") {
    super(message, 403, "UNAUTHORIZED");
  }
}
