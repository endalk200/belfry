---
"@belfry/cli": minor
---

Read telemetry from the terminal, on your own or through a coding agent. `belfry services`, `errors`, `traces`, `trace`, `span`, `logs`, `log`, and `attributes` search and show what your applications sent, with `--wait` for telemetry that is still on its way and `--json` for scripts. `belfry doctor` finds out why telemetry is not arriving.

`belfry skills install` adds two skills to Claude, Codex, or OpenCode: `belfry-setup` connects a project, and `belfry-debug` investigates with its telemetry. They replace the single `belfry-debug` skill.

Searching traces by text now finds exception types and messages in telemetry received from this version on. An empty browser Workspace shows how to connect a first Service. A mistyped flag no longer prints a stack trace.
