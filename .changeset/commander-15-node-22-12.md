---
"@oj-labs/migrateguard": minor
"@oj-labs/project-doctor": minor
"@oj-labs/queuelens": minor
"@oj-labs/webhooklab": minor
---

Upgrade the CLI parser to commander 15, which now requires Node.js 22.12 or later (`engines.node` goes from `>=22` to `>=22.12`). Command-line flags behave as before. One visible difference: an error for unexpected extra arguments now names the arguments. The WebhookLab and QueueLens dashboards are now built with React 19 and Vite 8, with no change to their features.
