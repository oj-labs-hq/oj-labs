import "reflect-metadata";
import { Body, Controller, Delete, Get, Inject, Module, Param, Patch } from "@nestjs/common";
import { createPermissionEngine, isOwner } from "@oj-labs/permissionkit";
import { RequirePermission } from "@oj-labs/permissionkit/nestjs";

export const PERMISSIONS = Symbol("PERMISSIONS");

export const engine = createPermissionEngine({
  roles: {
    viewer: ["projects.read"],
    member: { permissions: ["projects.update"], inherits: ["viewer"] },
    owner: { permissions: ["projects.*"], inherits: ["member"] },
  },
  policies: [
    { name: "leads-archive-own", action: "projects.archive", condition: isOwner("leadId") },
  ],
});

export const projects = new Map([
  ["apollo", { id: "apollo", name: "Apollo", leadId: "grace" }],
  ["gemini", { id: "gemini", name: "Gemini", leadId: "linus" }],
]);

type Req = { params: { id: string } };

@Controller("projects")
export class ProjectsController {
  @Get()
  @RequirePermission("projects.read")
  list() {
    return [...projects.values()];
  }

  @Patch(":id")
  @RequirePermission("projects.update")
  update(@Param("id") id: string, @Body() body: { name?: string }) {
    const p = projects.get(id);
    if (p && body.name) p.name = body.name;
    return p;
  }

  @Patch(":id/archive")
  @RequirePermission<Req>("projects.archive", { resource: (req) => projects.get(req.params.id) })
  archive(@Param("id") id: string) {
    return { id, archived: true };
  }

  @Delete(":id")
  @RequirePermission("projects.delete")
  remove(@Param("id") id: string) {
    return { deleted: projects.delete(id) };
  }
}

@Module({
  controllers: [ProjectsController],
  providers: [{ provide: PERMISSIONS, useValue: engine }],
})
export class AppModule {
  // Exposed so other providers can inject the engine for programmatic checks.
  constructor(@Inject(PERMISSIONS) readonly permissions: typeof engine) {}
}
