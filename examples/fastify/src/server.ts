import { buildApp } from "./app.js";

const app = await buildApp();
await app.listen({ port: Number(process.env.PORT ?? 3001) });
console.log(
  "Try: curl -H 'x-user: alice' -H 'x-tenant: acme' http://localhost:3001/invoices/inv_1",
);
