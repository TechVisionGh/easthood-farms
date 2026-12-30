// Typed errors. A RuleError message is safe to show the person using the app.
export class RuleError extends Error {
  constructor(message, status = 409, extra = {}) {
    super(message);
    this.status = status;
    this.extra = extra;
  }
}
export class BadRequest extends RuleError {
  constructor(message, extra = {}) {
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

/** True for a MySQL duplicate-key (unique constraint) violation. */
export function isUniqueViolation(e) {
  return !!e && (e.code === "ER_DUP_ENTRY" || e.errno === 1062);
}
