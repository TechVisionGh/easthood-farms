/** A rule was broken. The message is safe to show to the person using the app. */
export class RuleError extends Error {
  status: number;
  extra: Record<string, unknown>;
  constructor(message: string, status = 409, extra: Record<string, unknown> = {}) {
    super(message);
    this.status = status;
    this.extra = extra;
  }
}

export class BadRequest extends RuleError {
  constructor(message: string, extra: Record<string, unknown> = {}) {
    super(message, 400, extra);
  }
}

export class NotFound extends RuleError {
  constructor(message = "Not found.") {
    super(message, 404);
  }
}

/** Pay and Claim was unreachable, misconfigured, or returned something unexpected. */
export class ProviderError extends Error {}

/** True for a PostgreSQL unique-constraint violation. */
export function isUniqueViolation(e: unknown): boolean {
  return typeof e === "object" && e !== null && (e as { code?: string }).code === "23505";
}
