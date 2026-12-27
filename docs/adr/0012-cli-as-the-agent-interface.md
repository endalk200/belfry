# CLI as the Agent Interface

Status: Accepted

Coding agents use Belfry through its CLI. Query commands sit directly over the
Query API and print compact text by default, or the exact Query API response
with `--json`. Until now agents called the HTTP API by hand, which meant building
nanosecond time ranges and full request bodies for every lookup.

A CLI works for any agent with a shell, and it can be piped and filtered. An MCP
server would help agents without a shell, but it would be a second agent
interface to keep equivalent. It is deferred until the CLI has proven itself,
not ruled out. If it is added, it must use the Query API and keep its query and
correlation semantics.

The agent instructions are two skills: a Setup Skill used once per project, and
a Debugging Skill used every day. They ship inside the CLI package so that the
instructions match the installed commands, and they remain installable from the
repository. The Setup Skill states what Belfry needs from a project's telemetry
and leaves the choice of instrumentation to the project.
