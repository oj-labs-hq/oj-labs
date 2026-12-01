/**
 * PermissionKit is dependency-free so it runs in browsers, edge runtimes and Node alike.
 * Its errors mirror the OJ Labs error shape (stable `code`, optional `hint`) without
 * importing the shared package.
 */
export class PermissionKitError extends Error {
  readonly code: string;
  readonly hint?: string;

  constructor(code: string, message: string, hint?: string) {
    super(message);
    this.name = "PermissionKitError";
    this.code = code;
    this.hint = hint;
  }
}

/** Thrown by `authorize()` when access is denied. Safe to map to HTTP 403. */
export class ForbiddenError extends PermissionKitError {
  readonly status = 403;
  readonly reason: string;
  readonly action: string;

  constructor(action: string, reason: string) {
    super("PK_FORBIDDEN", `Not allowed to perform "${action}".`);
    this.name = "ForbiddenError";
    this.action = action;
    this.reason = reason;
  }
}

export class ConfigurationError extends PermissionKitError {
  constructor(message: string, hint?: string) {
    super("PK_CONFIG_INVALID", message, hint);
    this.name = "ConfigurationError";
  }
}
