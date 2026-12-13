---
"@oj-labs/webhooklab": patch
---

Event ids now sort strictly in capture order within a process. Two requests captured in the same millisecond used to sort by their random suffix, so the request list could show them in the wrong order and retention could delete the newer one instead of the oldest. Existing ids on disk keep working.
