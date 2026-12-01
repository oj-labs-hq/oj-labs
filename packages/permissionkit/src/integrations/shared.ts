import type { PermissionEngine } from "../core/engine.js";
import type { Decision, Resource, Subject } from "../core/types.js";

type MaybePromise<T> = T | Promise<T>;

/** Options shared by every framework integration. `Req` is the framework's request type. */
export interface GuardOptions<Req> {
  /** Extract the authenticated subject. Return undefined for anonymous requests (→ 401). */
  subject: (req: Req) => MaybePromise<Subject | undefined | null>;
  /** Load the resource being acted on, if any. Return undefined when it does not exist. */
  resource?: (req: Req) => MaybePromise<Resource | undefined | null>;
  context?: (req: Req) => MaybePromise<Record<string, unknown>>;
}

export type GuardOutcome =
  | { status: 401; decision?: undefined }
  | { status: 403; decision: Decision }
  | { status: 200; decision: Decision };

export async function evaluateGuard<Req>(
  engine: PermissionEngine<string>,
  action: string,
  options: GuardOptions<Req>,
  req: Req,
): Promise<GuardOutcome> {
  const subject = await options.subject(req);
  if (!subject) return { status: 401 };
  const resource = options.resource ? ((await options.resource(req)) ?? undefined) : undefined;
  const context = options.context ? await options.context(req) : undefined;
  const decision = await engine.check({ subject, action, resource, context });
  return decision.allowed ? { status: 200, decision } : { status: 403, decision };
}

/** Response bodies intentionally omit the decision reason so attackers learn nothing about policy. */
export const unauthorizedBody = {
  error: { code: "PK_UNAUTHENTICATED", message: "Authentication required." },
} as const;

export const forbiddenBody = {
  error: { code: "PK_FORBIDDEN", message: "You do not have permission to perform this action." },
} as const;
