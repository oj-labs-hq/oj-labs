# @oj-labs/webhooklab

## 0.1.2

### Patch Changes

- bf83f19: Event ids now sort strictly in capture order within a process. Two requests captured in the same millisecond used to sort by their random suffix, so the request list could show them in the wrong order and retention could delete the newer one instead of the oldest. Existing ids on disk keep working.

## 0.1.1

### Patch Changes

- Published through npm Trusted Publishing (OIDC) with provenance; no npm token is used in the release pipeline.

## 0.1.0

- Initial release.
