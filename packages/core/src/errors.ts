export class QuotaExceededError extends Error {
  readonly code = 'quota_exceeded' as const;
  constructor(message: string) {
    super(message);
    this.name = 'QuotaExceededError';
  }
}

export class ValidationError extends Error {
  readonly code = 'validation_failed' as const;
  constructor(message: string) {
    super(message);
    this.name = 'ValidationError';
  }
}
