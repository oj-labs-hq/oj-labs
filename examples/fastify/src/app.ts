import Fastify, { type FastifyRequest } from "fastify";
import {
  MemoryRoleStore,
  createPermissionEngine,
  isOwner,
  loadRoles,
  withStoredAssignments,
  type Subject,
} from "@oj-labs/permissionkit";
import { requirePermission } from "@oj-labs/permissionkit/fastify";

/**
 * Multi-tenant invoicing API. Roles live in a RoleStore (swap MemoryRoleStore for SqlRoleStore
 * in production), assignments are tenant-scoped, and the engine refuses cross-tenant access.
 */
export const store = new MemoryRoleStore({
  roles: [
    { name: "member", permissions: ["invoices.read"], deny: [], inherits: [] },
    {
      name: "accountant",
      permissions: ["invoices.create", "invoices.update"],
      deny: [],
      inherits: ["member"],
    },
  ],
  assignments: {
    alice: [{ role: "accountant", tenantId: "acme" }],
    bob: [
      { role: "member", tenantId: "acme" },
      { role: "accountant", tenantId: "globex" },
    ],
  },
});

const invoices = [
  { id: "inv_1", tenantId: "acme", ownerId: "alice", total: 120 },
  { id: "inv_2", tenantId: "globex", ownerId: "bob", total: 75 },
];

export async function buildApp() {
  const engine = createPermissionEngine({
    multiTenant: true,
    policies: [{ name: "owners-void", action: "invoices.void", condition: isOwner() }],
  });
  await loadRoles(engine, store);

  const app = Fastify();
  // Demo authentication: user and tenant come from headers.
  const subject = async (req: FastifyRequest): Promise<Subject | undefined> => {
    const id = req.headers["x-user"];
    const tenantId = req.headers["x-tenant"];
    if (typeof id !== "string" || typeof tenantId !== "string") return undefined;
    return withStoredAssignments(store, { id, tenantId });
  };
  const invoice = (req: FastifyRequest) =>
    invoices.find((i) => i.id === (req.params as { id: string }).id);

  app.get(
    "/invoices/:id",
    { preHandler: requirePermission(engine, "invoices.read", { subject, resource: invoice }) },
    async (req) => invoice(req),
  );
  app.patch(
    "/invoices/:id",
    { preHandler: requirePermission(engine, "invoices.update", { subject, resource: invoice }) },
    async (req) => ({ ...invoice(req), updated: true }),
  );
  app.post(
    "/invoices/:id/void",
    { preHandler: requirePermission(engine, "invoices.void", { subject, resource: invoice }) },
    async () => ({ voided: true }),
  );
  return app;
}
