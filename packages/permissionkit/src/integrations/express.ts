import type { PermissionEngine } from "../core/engine.js";
import type { Decision } from "../core/types.js";
import { evaluateGuard, forbiddenBody, unauthorizedBody, type GuardOptions } from "./shared.js";

/**
 * Express integration. Typed structurally so `permissionkit` has no runtime or type
 * dependency on Express; any Express 4/5 compatible request/response works.
 */
export interface ExpressLikeResponse {
  status(code: number): ExpressLikeResponse;
  json(body: unknown): unknown;
  locals?: Record<string, unknown>;
}
export type ExpressNext = (err?: unknown) => void;

export interface ExpressGuardOptions<Req> extends GuardOptions<Req> {
  /** Custom denial handling. Defaults to a JSON 401/403 response. */
  onDenied?: (req: Req, res: ExpressLikeResponse, status: 401 | 403, decision?: Decision) => void;
}

/**
 * Middleware that only calls `next()` when the action is allowed. The decision is exposed as
 * `res.locals.permissionDecision` for logging.
 *
 * ```ts
 * app.patch("/posts/:id", requirePermission(engine, "posts.update", {
 *   subject: (req) => req.user,
 *   resource: (req) => posts.find(req.params.id),
 * }), handler);
 * ```
 */
// `Req` is inferred from your `subject`/`resource` callbacks, so `(req: express.Request) => …`
// type-checks without casts and without this package depending on @types/express.
export function requirePermission<Req = unknown>(
  engine: PermissionEngine<string>,
  action: string,
  options: ExpressGuardOptions<Req>,
) {
  return (req: Req, res: ExpressLikeResponse, next: ExpressNext): void => {
    evaluateGuard(engine, action, options, req).then(
      (outcome) => {
        if (res.locals) res.locals.permissionDecision = outcome.decision;
        if (outcome.status === 200) return next();
        if (options.onDenied) return options.onDenied(req, res, outcome.status, outcome.decision);
        res.status(outcome.status).json(outcome.status === 401 ? unauthorizedBody : forbiddenBody);
      },
      // Errors from subject/resource loaders go to Express' error handler, never silently allow.
      (err: unknown) => next(err),
    );
  };
}
