import { createApp } from "./bootstrap.js";

const app = await createApp();
await app.listen(Number(process.env.PORT ?? 3002));
console.log("Try: curl -H 'x-user: linus' http://localhost:3002/projects");
