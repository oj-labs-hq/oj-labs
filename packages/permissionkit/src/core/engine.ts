import { DecisionCache } from "./cache.js";
import { ConfigurationError, ForbiddenError, PermissionKitError } from "./errors.js";
import { isValidAction, matches, parsePattern, type ParsedPattern } from "./patterns.js";
import type {
  AuthorizationRequest,
  Condition,
  ConditionContext,
  Decision,
  DecisionReason,
  EngineOptions,
  PermissionEntry,
  PolicyDefinition,
  PolicySnapshot,
  Resource,
  RoleAssignment,
  RoleDefinition,
  RolesConfig,
  Subject,
} from "./types.js";

interface CompiledRole {
  name: string;
  grants: ParsedPattern[];
  conditional: Array<{ pattern: ParsedPattern; when: Condition; description?: string }>;
  deny: ParsedPattern[];
  inherits: string[];
  description?: string;
}

interface CompiledPolicy {
  name: string;
  patterns: ParsedPattern[];
  effect: "allow" | "deny";
  condition: Condition;
  description?: string;
}

const ROLE_NAME = /^[A-Za-z0-9_:.-]+$/;

const now = (): number =>
  typeof globalThis.performance?.now === "function" ? globalThis.performance.now() : Date.now();

function normaliseRole(def: RoleDefinition | readonly PermissionEntry[]): RoleDefinition {
  return Array.isArray(def)
    ? { permissions: def as readonly PermissionEntry[] }
    : (def as RoleDefinition);
}

export interface PermissionEngine<A extends string = string> {
  /** Resolves to true only when the request is explicitly allowed. */
  can(request: AuthorizationRequest<A>): Promise<boolean>;
  /** Full decision including the reason and what matched. */
  check(request: AuthorizationRequest<A>): Promise<Decision>;
  /** Like `check`, but throws `ForbiddenError` when denied. */
  authorize(request: AuthorizationRequest<A>): Promise<Decision>;
  /** Returns the subset of resources the subject may perform `action` on, preserving order. */
  filter<R extends Resource>(
    request: Omit<AuthorizationRequest<A>, "resource">,
    resources: readonly R[],
  ): Promise<R[]>;
  definePolicy(policy: PolicyDefinition): void;
  removePolicy(name: string): boolean;
  setRole(name: string, definition: RoleDefinition | readonly PermissionEntry[]): void;
  removeRole(name: string): boolean;
  /** Replace every role at once (e.g. after loading from a store). Validated atomically. */
  replaceRoles(roles: RolesConfig): void;
  /** Drop cached decisions for one subject (after a role change) or for everyone. */
  invalidate(subjectId?: string): number;
  /**
   * Unconditional permission patterns the subject holds in the current tenant. Use this for
   * UI hints only — conditional rules and policies are not reflected; always call `can`.
   */
  permissionsFor(subject: Subject, resource?: Resource): string[];
  snapshot(): PolicySnapshot;
  readonly version: string;
  readonly revision: number;
}

export function createPermissionEngine<const A extends string = string>(
  options: EngineOptions<A> = {},
): PermissionEngine<A> {
  const allowGlobal = options.allowGlobalWildcard ?? false;
  const multiTenant = options.multiTenant ?? false;
  const version = options.version ?? "1";
  const knownActions = options.actions ? new Set<string>(options.actions) : undefined;

  if (knownActions) {
    for (const a of knownActions) {
      if (!isValidAction(a))
        throw new ConfigurationError(`Invalid action name "${a}" in actions list.`);
    }
  }

  let roles = new Map<string, CompiledRole>();
  let closures = new Map<string, string[]>();
  const policies = new Map<string, CompiledPolicy>();
  let revision = 0;

  const cache =
    options.cache === false
      ? undefined
      : new DecisionCache(options.cache?.maxEntries ?? 10_000, options.cache?.ttlMs ?? 60_000);

  const checkPatternAgainstActions = (pattern: ParsedPattern, where: string) => {
    if (!knownActions || pattern.wildcard) return;
    if (!knownActions.has(pattern.raw)) {
      throw new ConfigurationError(
        `${where} references unknown action "${pattern.raw}".`,
        "Add it to the `actions` list or fix the typo.",
      );
    }
  };

  const compileRole = (
    name: string,
    raw: RoleDefinition | readonly PermissionEntry[],
  ): CompiledRole => {
    if (!ROLE_NAME.test(name)) throw new ConfigurationError(`Invalid role name "${name}".`);
    const def = normaliseRole(raw);
    const role: CompiledRole = {
      name,
      grants: [],
      conditional: [],
      deny: [],
      inherits: [...(def.inherits ?? [])],
      description: def.description,
    };
    for (const entry of def.permissions ?? []) {
      if (typeof entry === "string") {
        const p = parsePattern(entry, allowGlobal);
        checkPatternAgainstActions(p, `Role "${name}"`);
        role.grants.push(p);
      } else if (entry && typeof entry === "object" && typeof entry.when === "function") {
        const p = parsePattern(entry.action, allowGlobal);
        checkPatternAgainstActions(p, `Role "${name}"`);
        role.conditional.push({ pattern: p, when: entry.when, description: entry.description });
      } else {
        throw new ConfigurationError(`Role "${name}" has an invalid permission entry.`);
      }
    }
    // Deny patterns may always use the global wildcard: denying everything is never an escalation.
    for (const d of def.deny ?? []) role.deny.push(parsePattern(d, true));
    return role;
  };

  /** Computes each role's inheritance closure, rejecting cycles and unknown parents. */
  const computeClosures = (all: Map<string, CompiledRole>): Map<string, string[]> => {
    const result = new Map<string, string[]>();
    const visit = (name: string, stack: string[]): string[] => {
      const cached = result.get(name);
      if (cached) return cached;
      if (stack.includes(name)) {
        throw new ConfigurationError(`Role inheritance cycle: ${[...stack, name].join(" → ")}.`);
      }
      const role = all.get(name);
      if (!role) {
        throw new ConfigurationError(
          `Role "${stack[stack.length - 1]}" inherits unknown role "${name}".`,
        );
      }
      const order: string[] = [name];
      for (const parent of role.inherits) {
        for (const r of visit(parent, [...stack, name])) if (!order.includes(r)) order.push(r);
      }
      result.set(name, order);
      return order;
    };
    for (const name of all.keys()) visit(name, []);
    return result;
  };

  const commitRoles = (next: Map<string, CompiledRole>) => {
    const nextClosures = computeClosures(next);
    roles = next;
    closures = nextClosures;
    bump();
  };

  const bump = () => {
    revision++;
    cache?.invalidate();
  };

  const compilePolicy = (p: PolicyDefinition): CompiledPolicy => {
    if (!p || typeof p.name !== "string" || p.name.length === 0) {
      throw new ConfigurationError("Policy requires a non-empty name.");
    }
    if (typeof p.condition !== "function") {
      throw new ConfigurationError(`Policy "${p.name}" requires a condition function.`);
    }
    const effect = p.effect ?? "allow";
    if (effect !== "allow" && effect !== "deny") {
      throw new ConfigurationError(`Policy "${p.name}" has invalid effect "${String(effect)}".`);
    }
    const actions = typeof p.action === "string" ? [p.action] : [...p.action];
    if (actions.length === 0)
      throw new ConfigurationError(`Policy "${p.name}" must target at least one action.`);
    const patterns = actions.map((a) => {
      // Allow policies with a global wildcard would be a silent escalation path; deny policies may use it.
      const parsed = parsePattern(a, effect === "deny" ? true : allowGlobal);
      checkPatternAgainstActions(parsed, `Policy "${p.name}"`);
      return parsed;
    });
    return { name: p.name, patterns, effect, condition: p.condition, description: p.description };
  };

  // Initial configuration
  {
    const initial = new Map<string, CompiledRole>();
    for (const [name, def] of Object.entries(options.roles ?? {}))
      initial.set(name, compileRole(name, def));
    closures = computeClosures(initial);
    roles = initial;
    for (const p of options.policies ?? []) {
      if (policies.has(p.name)) throw new ConfigurationError(`Duplicate policy name "${p.name}".`);
      policies.set(p.name, compilePolicy(p));
    }
  }

  const assignmentApplies = (
    a: RoleAssignment,
    tenantId: string | undefined,
    resource?: Resource,
  ): boolean => {
    if (a.tenantId !== undefined && a.tenantId !== tenantId) return false;
    if (a.resourceType !== undefined && resource?.type !== a.resourceType) return false;
    if (a.resourceId !== undefined && resource?.id !== a.resourceId) return false;
    return true;
  };

  /** Applicable roles in deterministic order: assignment order, then inheritance order. */
  const effectiveRoles = (subject: Subject, resource?: Resource): CompiledRole[] => {
    const names: string[] = [];
    for (const r of subject.roles ?? []) {
      const assignment: RoleAssignment = typeof r === "string" ? { role: r } : r;
      if (!assignment || typeof assignment.role !== "string") continue;
      if (!assignmentApplies(assignment, subject.tenantId, resource)) continue;
      // Unknown role names grant nothing: deny-by-default beats failing open on a typo.
      for (const n of closures.get(assignment.role) ?? []) if (!names.includes(n)) names.push(n);
    }
    return names.map((n) => roles.get(n)).filter((r): r is CompiledRole => r !== undefined);
  };

  const validateRequest = (req: AuthorizationRequest<string>): string | undefined => {
    if (!req || typeof req !== "object") return "request must be an object";
    const s = req.subject;
    if (!s || typeof s !== "object") return "subject is required";
    if (typeof s.id !== "string" || s.id.length === 0)
      return "subject.id must be a non-empty string";
    if (s.roles !== undefined && !Array.isArray(s.roles)) return "subject.roles must be an array";
    if (s.permissions !== undefined && !Array.isArray(s.permissions))
      return "subject.permissions must be an array";
    if (s.deny !== undefined && !Array.isArray(s.deny)) return "subject.deny must be an array";
    if (!isValidAction(req.action)) return "action must be a dotted name without wildcards";
    if (knownActions && !knownActions.has(req.action)) return `unknown action "${req.action}"`;
    if (req.resource !== undefined && (req.resource === null || typeof req.resource !== "object")) {
      return "resource must be an object";
    }
    return undefined;
  };

  const cacheKey = (req: AuthorizationRequest<string>): string => {
    const s = req.subject;
    const roleKeys = (s.roles ?? [])
      .map((r) =>
        typeof r === "string"
          ? r
          : [r.role, r.tenantId ?? "", r.resourceType ?? "", r.resourceId ?? ""].join("\u0001"),
      )
      .sort();
    return JSON.stringify([
      revision,
      s.id,
      s.tenantId ?? null,
      roleKeys,
      [...(s.permissions ?? [])].sort(),
      [...(s.deny ?? [])].sort(),
      req.action,
      req.resource?.type ?? null,
      req.resource?.id ?? null,
      req.resource?.tenantId ?? null,
    ]);
  };

  const evaluate = async (
    req: AuthorizationRequest<string>,
  ): Promise<{
    decision: Omit<Decision, "cached" | "durationMs" | "evaluatedAt" | "policyVersion">;
    cacheable: boolean;
  }> => {
    const { subject, action, resource } = req;
    const base = { action, subjectId: subject.id, tenantId: subject.tenantId };
    let usedConditions = false;
    let conditionError: string | undefined;

    if (multiTenant) {
      if (!subject.tenantId)
        return {
          decision: { ...base, allowed: false, reason: "missing_tenant" },
          cacheable: false,
        };
      if (resource && resource.tenantId === undefined) {
        return {
          decision: {
            ...base,
            allowed: false,
            reason: "missing_tenant",
            error: "resource has no tenantId",
          },
          cacheable: false,
        };
      }
      if (resource && resource.tenantId !== subject.tenantId) {
        return {
          decision: { ...base, allowed: false, reason: "tenant_mismatch" },
          cacheable: false,
        };
      }
    }

    const ctx: ConditionContext = {
      subject,
      action,
      resource,
      context: req.context ?? {},
      relation: async (relation: string) => {
        if (!options.relationResolver) {
          throw new PermissionKitError(
            "PK_NO_RELATION_RESOLVER",
            `Condition asked for relation "${relation}" but no relationResolver is configured.`,
          );
        }
        return Boolean(await options.relationResolver({ subject, relation, resource }));
      },
    };

    const runCondition = async (fn: Condition, label: string): Promise<boolean> => {
      usedConditions = true;
      try {
        // Only a literal `true` grants: a condition returning a truthy object must not pass by accident.
        return (await fn(ctx)) === true;
      } catch (err) {
        conditionError = `${label}: ${err instanceof Error ? err.message : String(err)}`;
        return false;
      }
    };

    const applicable = effectiveRoles(subject, resource);

    // 1. Explicit denies always win.
    for (const raw of subject.deny ?? []) {
      let p: ParsedPattern;
      try {
        p = parsePattern(raw, true);
      } catch {
        // An unparseable deny entry is a bug in the caller; deny rather than ignore it.
        return {
          decision: {
            ...base,
            allowed: false,
            reason: "invalid_request",
            error: `invalid deny pattern "${raw}"`,
          },
          cacheable: false,
        };
      }
      if (matches(p, action)) {
        return {
          decision: { ...base, allowed: false, reason: "explicit_deny", matched: { pattern: raw } },
          cacheable: true,
        };
      }
    }
    for (const role of applicable) {
      for (const p of role.deny) {
        if (matches(p, action)) {
          return {
            decision: {
              ...base,
              allowed: false,
              reason: "explicit_deny",
              matched: { role: role.name, pattern: p.raw },
            },
            cacheable: true,
          };
        }
      }
    }
    for (const policy of policies.values()) {
      if (policy.effect !== "deny" || !policy.patterns.some((p) => matches(p, action))) continue;
      usedConditions = true;
      let holds: boolean;
      try {
        holds = (await policy.condition(ctx)) === true;
      } catch (err) {
        // A deny policy that cannot be evaluated must fail closed.
        return {
          decision: {
            ...base,
            allowed: false,
            reason: "condition_error",
            matched: { policy: policy.name },
            error: `policy "${policy.name}": ${err instanceof Error ? err.message : String(err)}`,
          },
          cacheable: false,
        };
      }
      if (holds) {
        return {
          decision: {
            ...base,
            allowed: false,
            reason: "policy_deny",
            matched: { policy: policy.name },
          },
          cacheable: false,
        };
      }
    }

    // 2. Unconditional grants.
    for (const role of applicable) {
      for (const p of role.grants) {
        if (matches(p, action)) {
          return {
            decision: {
              ...base,
              allowed: true,
              reason: "role",
              matched: { role: role.name, pattern: p.raw },
            },
            cacheable: !usedConditions,
          };
        }
      }
    }
    for (const raw of subject.permissions ?? []) {
      let p: ParsedPattern;
      try {
        p = parsePattern(raw, allowGlobal);
      } catch {
        continue; // invalid or disallowed direct grants grant nothing
      }
      if (matches(p, action)) {
        return {
          decision: { ...base, allowed: true, reason: "direct", matched: { pattern: raw } },
          cacheable: !usedConditions,
        };
      }
    }

    // 3. Conditional grants, then allow policies.
    for (const role of applicable) {
      for (const c of role.conditional) {
        if (!matches(c.pattern, action)) continue;
        if (await runCondition(c.when, `role "${role.name}" conditional "${c.pattern.raw}"`)) {
          return {
            decision: {
              ...base,
              allowed: true,
              reason: "role",
              matched: { role: role.name, pattern: c.pattern.raw },
            },
            cacheable: false,
          };
        }
      }
    }
    for (const policy of policies.values()) {
      if (policy.effect !== "allow" || !policy.patterns.some((p) => matches(p, action))) continue;
      if (await runCondition(policy.condition, `policy "${policy.name}"`)) {
        return {
          decision: { ...base, allowed: true, reason: "policy", matched: { policy: policy.name } },
          cacheable: false,
        };
      }
    }

    const reason: DecisionReason = conditionError ? "condition_error" : "no_match";
    return {
      decision: {
        ...base,
        allowed: false,
        reason,
        ...(conditionError ? { error: conditionError } : {}),
      },
      cacheable: !usedConditions,
    };
  };

  const audit = async (decision: Decision, req: AuthorizationRequest<string>) => {
    if (!options.onDecision) return;
    try {
      await options.onDecision(decision, req);
    } catch (err) {
      options.onAuditError?.(err);
    }
  };

  const check = async (req: AuthorizationRequest<string>): Promise<Decision> => {
    const started = now();
    const invalid = validateRequest(req);
    if (invalid) {
      const decision: Decision = {
        allowed: false,
        reason: "invalid_request",
        action: typeof req?.action === "string" ? req.action : "",
        subjectId: typeof req?.subject?.id === "string" ? req.subject.id : "",
        policyVersion: version,
        cached: false,
        error: invalid,
        evaluatedAt: new Date().toISOString(),
        durationMs: now() - started,
      };
      await audit(decision, req);
      return decision;
    }

    const key = cache ? cacheKey(req) : undefined;
    if (cache && key) {
      const hit = cache.get(key);
      if (hit) {
        const decision: Decision = {
          ...hit,
          cached: true,
          evaluatedAt: new Date().toISOString(),
          durationMs: now() - started,
        };
        await audit(decision, req);
        return decision;
      }
    }

    const { decision: partial, cacheable } = await evaluate(req);
    const decision: Decision = {
      ...partial,
      policyVersion: version,
      cached: false,
      evaluatedAt: new Date().toISOString(),
      durationMs: now() - started,
    };
    if (cache && key && cacheable) cache.set(key, decision);
    await audit(decision, req);
    return decision;
  };

  const engine: PermissionEngine<A> = {
    get version() {
      return version;
    },
    get revision() {
      return revision;
    },
    check,
    can: async (req) => (await check(req)).allowed,
    authorize: async (req) => {
      const d = await check(req);
      if (!d.allowed) throw new ForbiddenError(d.action, d.reason);
      return d;
    },
    filter: async (req, resources) => {
      const out: (typeof resources)[number][] = [];
      for (const resource of resources) {
        if ((await check({ ...req, resource } as AuthorizationRequest<string>)).allowed)
          out.push(resource);
      }
      return out;
    },
    definePolicy: (policy) => {
      if (policies.has(policy?.name)) {
        throw new ConfigurationError(
          `Policy "${policy.name}" already exists.`,
          "Call removePolicy first to replace it.",
        );
      }
      policies.set(policy.name, compilePolicy(policy));
      bump();
    },
    removePolicy: (name) => {
      const removed = policies.delete(name);
      if (removed) bump();
      return removed;
    },
    setRole: (name, definition) => {
      const next = new Map(roles);
      next.set(name, compileRole(name, definition));
      commitRoles(next);
    },
    removeRole: (name) => {
      if (!roles.has(name)) return false;
      const next = new Map(roles);
      next.delete(name);
      commitRoles(next); // throws if another role still inherits it
      return true;
    },
    replaceRoles: (config) => {
      const next = new Map<string, CompiledRole>();
      for (const [name, def] of Object.entries(config)) next.set(name, compileRole(name, def));
      commitRoles(next);
    },
    invalidate: (subjectId) => cache?.invalidate(subjectId) ?? 0,
    permissionsFor: (subject, resource) => {
      if (multiTenant && !subject.tenantId) return [];
      const denied = new Set<string>();
      const out: string[] = [];
      for (const role of effectiveRoles(subject, resource)) {
        role.deny.forEach((d) => denied.add(d.raw));
        for (const g of role.grants) if (!out.includes(g.raw)) out.push(g.raw);
      }
      for (const p of subject.permissions ?? []) if (!out.includes(p)) out.push(p);
      (subject.deny ?? []).forEach((d) => denied.add(d));
      return out.filter((p) => !denied.has(p));
    },
    snapshot: () => ({
      version,
      revision,
      roles: [...roles.values()].map((r) => ({
        name: r.name,
        permissions: r.grants.map((g) => g.raw),
        conditionalPermissions: r.conditional.map((c) => c.pattern.raw),
        deny: r.deny.map((d) => d.raw),
        inherits: [...r.inherits],
        ...(r.description ? { description: r.description } : {}),
      })),
      policies: [...policies.values()].map((p) => ({
        name: p.name,
        action: p.patterns.map((x) => x.raw),
        effect: p.effect,
        ...(p.description ? { description: p.description } : {}),
      })),
    }),
  };
  return engine;
}
