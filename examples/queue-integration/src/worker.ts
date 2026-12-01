import { connectionFromEnv, startWorkers } from "./queues.js";

const workers = startWorkers(connectionFromEnv());
console.log(`Started ${workers.length} workers.`);
const shutdown = async () => {
  await Promise.all(workers.map((w) => w.close()));
  process.exit(0);
};
process.once("SIGINT", shutdown);
process.once("SIGTERM", shutdown);
