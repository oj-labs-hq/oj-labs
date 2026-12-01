import { connectionFromEnv, createQueues } from "./queues.js";

const queues = createQueues(connectionFromEnv());
const templates = ["welcome", "password-reset", "invoice"];

console.log("Adding jobs every 500ms. Open QueueLens to watch them: pnpm queuelens");
setInterval(async () => {
  const template = templates[Math.floor(Math.random() * templates.length)]!;
  await queues.emails.add(`send-${template}`, { to: "user@example.com", template });
  if (Math.random() < 0.1)
    await queues.reports.add(
      "monthly-revenue",
      { month: "2026-10" },
      { delay: Math.random() < 0.5 ? 10_000 : 0 },
    );
}, 500);
