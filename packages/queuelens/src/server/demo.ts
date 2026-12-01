import type { MemoryQueueAdapter } from "../adapters/memory.js";

/**
 * Synthetic workload for `queuelens start --demo`: three queues with realistic job names,
 * variable durations, occasional failures and retries. It runs on the in-memory adapter only
 * and the UI labels the session as a demo.
 */
export function startDemoWorkload(adapter: MemoryQueueAdapter): () => void {
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
  const rand = (min: number, max: number) => min + Math.random() * (max - min);
  const stops: Array<() => void> = [];

  for (const q of ["emails", "reports", "webhooks"]) adapter.createQueue(q);

  stops.push(
    adapter.process(
      "emails",
      async (job) => {
        await sleep(rand(40, 260));
        if (Math.random() < 0.06)
          throw new Error("SMTP 421: service not available, closing transmission channel");
        job.log(`delivered to ${(job.data as { to?: string }).to ?? "recipient"}`);
        return { messageId: `msg_${job.id}` };
      },
      4,
    ),
  );
  stops.push(
    adapter.process(
      "reports",
      async (job) => {
        for (let p = 0; p <= 100; p += 25) {
          job.progress(p);
          await sleep(rand(150, 400));
        }
        if (Math.random() < 0.1) throw new Error("Timeout: warehouse query exceeded 30s");
        return { rows: Math.round(rand(100, 50_000)) };
      },
      1,
    ),
  );
  stops.push(
    adapter.process(
      "webhooks",
      async () => {
        await sleep(rand(20, 180));
        if (Math.random() < 0.15)
          throw new Error("POST https://partner.example/hooks responded 503");
        return { delivered: true };
      },
      2,
    ),
  );

  const templates = ["welcome", "password-reset", "invoice", "weekly-digest"];
  const producer = setInterval(() => {
    void adapter.add(
      "emails",
      `send-${templates[Math.floor(Math.random() * templates.length)]}`,
      { to: `user${Math.floor(rand(1, 9999))}@example.com`, template: "welcome", locale: "en" },
      { attempts: 3, backoffMs: 1000 },
    );
    if (Math.random() < 0.3)
      void adapter.add(
        "webhooks",
        "deliver-event",
        {
          endpoint: "https://partner.example/hooks",
          event: "order.created",
          orderId: Math.floor(rand(1000, 9999)),
        },
        { attempts: 2, backoffMs: 500 },
      );
    if (Math.random() < 0.08)
      void adapter.add(
        "reports",
        "monthly-revenue",
        { month: "2026-10", format: "csv" },
        { delay: Math.random() < 0.5 ? 15_000 : 0 },
      );
  }, 450);
  producer.unref?.();
  stops.push(() => clearInterval(producer));
  return () => stops.forEach((s) => s());
}
