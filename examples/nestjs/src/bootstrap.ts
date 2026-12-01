import "reflect-metadata";
import { NestFactory } from "@nestjs/core";
import type { Subject } from "@oj-labs/permissionkit";
import { createPermissionGuard } from "@oj-labs/permissionkit/nestjs";
import { AppModule, engine } from "./app.module.js";

const users: Record<string, Subject> = {
  grace: { id: "grace", roles: ["member"] },
  linus: { id: "linus", roles: ["viewer"] },
  ada: { id: "ada", roles: ["owner"] },
};

export async function createApp() {
  const app = await NestFactory.create(AppModule, { logger: false });
  // Global guard: routes without @RequirePermission stay public; use unannotated: "deny" to invert.
  app.useGlobalGuards(
    createPermissionGuard<{ headers: Record<string, string | undefined> }>(engine, {
      subject: (req) => users[req.headers["x-user"] ?? ""],
    }),
  );
  return app;
}
