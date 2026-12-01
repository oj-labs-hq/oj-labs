import type { Condition } from "./types.js";

/**
 * Reusable conditions for common authorization rules. They compose with `all`, `any` and
 * `not`, so most policies can be expressed without writing a custom function.
 */

/** True when `resource[field]` equals the subject's id. */
export function isOwner(field = "ownerId"): Condition {
  return ({ subject, resource }) =>
    resource !== undefined && resource[field] === subject.id && subject.id !== "";
}

/** True when subject and resource are in the same tenant. Missing tenants never match. */
export function sameTenant(): Condition {
  return ({ subject, resource }) =>
    subject.tenantId !== undefined &&
    resource?.tenantId !== undefined &&
    subject.tenantId === resource.tenantId;
}

/** True when `subject.attributes[name]` strictly equals `value`. */
export function hasAttribute(name: string, value: unknown): Condition {
  return ({ subject }) => subject.attributes?.[name] === value;
}

/** True when the request context contains `key` with the given value. */
export function contextEquals(key: string, value: unknown): Condition {
  return ({ context }) => context[key] === value;
}

/** Relationship check, e.g. `hasRelation("editor")` → is subject an editor of the resource? */
export function hasRelation(relation: string): Condition {
  return (ctx) => ctx.relation(relation);
}

export function all(...conditions: Condition[]): Condition {
  return async (ctx) => {
    for (const c of conditions) {
      if (!(await c(ctx))) return false;
    }
    return conditions.length > 0;
  };
}

export function any(...conditions: Condition[]): Condition {
  return async (ctx) => {
    for (const c of conditions) {
      if (await c(ctx)) return true;
    }
    return false;
  };
}

export function not(condition: Condition): Condition {
  return async (ctx) => !(await condition(ctx));
}
