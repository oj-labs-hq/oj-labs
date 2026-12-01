import type { PermissionEngine } from "../core/engine.js";
import type { Decision } from "../core/types.js";
import { evaluateGuard, forbiddenBody, unauthorizedBody, type GuardOptions } from "./shared.js";

/** Structural Fastify types so there is no hard dependency on a Fastify version. */
export interface FastifyLikeReply {
  code(status: number): FastifyLikeReply;
  send(payload?: unknown): unknown;
}

export interface FastifyGuardOptions<Req> extends GuardOptions<Req> {
  onDenied?: (req: Req, reply: FastifyLikeReply, status: 401 | 403, decision?: Decision) => unknown;
}

/**
 * Returns an async `preHandler` hook.
 *
 * ```ts
 * app.delete("/posts/:id", {
 *   preHandler: requirePermission(engine, "posts.delete", { subject: (req) => req.user }),
 * }, handler);
 * ```
 */
export function requirePermission<Req = unknown>(
  engine: PermissionEngine<string>,
  action: string,
  options: FastifyGuardOptions<Req>,
) {
  return async (req: Req, reply: FastifyLikeReply): Promise<void> => {
    const outcome = await evaluateGuard(engine, action, options, req);
    (req as { permissionDecision?: Decision }).permissionDecision = outcome.decision;
    if (outcome.status === 200) return;
    if (options.onDenied) {
      await options.onDenied(req, reply, outcome.status, outcome.decision);
      return;
    }
    // Returning the reply after send() tells Fastify the hook finished the response.
    await reply
      .code(outcome.status)
      .send(outcome.status === 401 ? unauthorizedBody : forbiddenBody);
  };
}
