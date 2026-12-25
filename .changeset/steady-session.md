---
"@belfry/cli": patch
---

Report a crashed query worker right away as unavailable instead of a slow query. `belfry config validate` now rejects out-of-range values in the config file even when an environment variable overrides them. When the selected span is no longer in a trace, the browser Workspace selects the failed or root span instead of the first one.
