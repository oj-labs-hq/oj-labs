import type { PermissionEngine } from "../core/engine.js";
import type { Resource } from "../core/types.js";
import { evaluateGuard, type GuardOptions } from "./shared.js";

/**
 * NestJS integration without a runtime dependency on @nestjs/*. Metadata is stored in a
 * WeakMap keyed by the handler/class instead of reflect-metadata, and the guard implements
 * Nest's `CanActivate` contract structurally.
 */
interface PermissionMeta<Req> {
  action: string;
  resource?: (req: Req) => Resource | undefined | null | Promise<Resource | undefined | null>;
}

const metadata = new WeakMap<object, PermissionMeta<never>>();

/** Marks a controller method (or a whole controller) as requiring a permission. */
export function RequirePermission<Req = unknown>(
  action: string,
  options: { resource?: PermissionMeta<Req>["resource"] } = {},
) {
  return (target: object, _key?: string | symbol, descriptor?: PropertyDescriptor): void => {
    const holder = descriptor?.value ?? target;
    metadata.set(holder as object, { action, resource: options.resource } as PermissionMeta<never>);
  };
}

/** Exposed for tests and custom guards. */
export function getRequiredPermission(handlerOrClass: object): PermissionMeta<unknown> | undefined {
  return metadata.get(handlerOrClass) as PermissionMeta<unknown> | undefined;
}

export interface ExecutionContextLike {
  getHandler(): object;
  getClass(): object;
  switchToHttp(): { getRequest<T = unknown>(): T };
}

export interface NestGuardOptions<Req> extends Omit<GuardOptions<Req>, "resource"> {
  /**
   * What to do for routes without `@RequirePermission`. Defaults to "allow" so the guard can be
   * registered globally alongside public routes; use "deny" for deny-by-default APIs.
   */
  unannotated?: "allow" | "deny";
}

/**
 * Creates a guard instance for `app.useGlobalGuards(...)` or `@UseGuards(...)`. Returning false
 * makes Nest respond with 403 Forbidden.
 */
export function createPermissionGuard<Req = unknown>(
  engine: PermissionEngine<string>,
  options: NestGuardOptions<Req>,
) {
  return {
    async canActivate(context: ExecutionContextLike): Promise<boolean> {
      const meta =
        (metadata.get(context.getHandler()) as PermissionMeta<Req> | undefined) ??
        (metadata.get(context.getClass()) as PermissionMeta<Req> | undefined);
      if (!meta) return (options.unannotated ?? "allow") === "allow";
      const req = context.switchToHttp().getRequest<Req>();
      const outcome = await evaluateGuard(
        engine,
        meta.action,
        { ...options, resource: meta.resource },
        req,
      );
      (req as { permissionDecision?: unknown }).permissionDecision = outcome.decision;
      return outcome.status === 200;
    },
  };
}
