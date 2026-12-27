# Belfry for Coding Agents

Status: ready-for-agent

Decision record: [ADR 0012](../../docs/adr/0012-cli-as-the-agent-interface.md).
Terms such as Service, Daemon, Telemetry Store, Query API, Setup Skill, and
Debugging Skill are defined in [CONTEXT.md](../../CONTEXT.md).

## Problem Statement

A coding agent changes an application that already sends telemetry to Belfry and
wants to know whether the change works. The evidence is in the Telemetry Store,
but it is hard to reach:

- The CLI manages the Daemon, database, and configuration. It cannot search or
  show telemetry.
- Agents must build HTTP requests by hand, with nanosecond timestamps, complete
  Service identities, and pagination cursors.
- Trace detail repeats the full resource and scope on every span, up to 500
  spans, which wastes the agent's context.
- Text search over traces misses exception messages. They are stored on span
  events, but only the event name is indexed.
- An agent that looks right after a test can find nothing, because exporters
  send in batches, and wrongly conclude that nothing failed.

Connecting a project is also harder than it should be. One skill covers both
setup and debugging, it includes long examples for particular frameworks, and it
is only in the repository, so it can describe commands the installed CLI lacks.
When telemetry does not arrive, neither the agent nor the developer has one
place that explains why.

## Solution

An agent runs the application, then asks Belfry what happened:

```sh
belfry traces --service checkout --since 2026-12-27T17:00:00Z --wait 10s
belfry errors --service checkout --since 2026-12-27T17:00:00Z
belfry trace <trace-id>
```

Answers are compact text with errors first, readable times, full IDs, and a
Workspace link that opens the same evidence in the browser. `--json` returns the
exact Query API response for scripts.

`belfry doctor` explains why telemetry is not arriving. `belfry skills install`
installs two skills: one that connects a project to Belfry and proves that it
works, and one that teaches the everyday debugging loop. An empty Workspace tells
the developer how to connect a first Service.

## User Stories

### Finding evidence

1. As a coding agent, I want to list the Services that sent telemetry, so that I can confirm my application is connected and use its exact identity.
2. As a coding agent, I want failures grouped by Service and message, so that I see each distinct problem once instead of reading every failing record.
3. As a coding agent, I want each failure group to show a count and its latest trace ID, so that I can open a concrete example.
4. As a coding agent, I want to search traces by Service, operation, status, duration, text, and attribute, so that I can find the request I just made.
5. As a coding agent, I want to search logs by Service, severity, trace, span, text, and attribute, so that I can find what the application reported.
6. As a coding agent, I want to search traces by the text of an exception message, so that an error I know about leads me to its trace.
7. As a coding agent, I want to open a trace as a span tree with its errors and correlated logs, so that I can follow one causal path.
8. As a coding agent, I want to open one complete span or log, so that I can read every attribute, event, and link.
9. As a coding agent, I want to list the attribute keys and values I can filter by, so that I do not guess at filters.

### Trusting the answer

10. As a coding agent, I want to use `5m` or an ISO timestamp as a time bound, so that I never calculate nanoseconds.
11. As a coding agent, I want to wait for matching telemetry, so that a batching exporter does not look like missing data.
12. As a coding agent, I want an empty answer to state what was searched and when the Service last sent anything, so that I do not mistake missing data for success.
13. As a coding agent, I want a clear notice and the next command when results are cut off, so that I know the answer is incomplete.
14. As a coding agent, I want to know when the Daemon was not running, so that I repeat the test instead of trusting an empty result.
15. As a coding agent, I want errors that say what to run next, so that I can recover without asking the developer.

### Using Belfry in scripts and alongside people

16. As a script author, I want `--json` to return the exact Query API response on standard output, so that I can parse it safely.
17. As a script author, I want documented exit codes, so that I can tell a wait timeout from a failure.
18. As a developer, I want every agent finding to include a Workspace link, so that I can check the evidence myself.
19. As a developer, I want query commands to leave a Daemon of another version running, so that an agent does not interrupt my session.

### Connecting a project

20. As a developer, I want an agent to connect my project using its own language and conventions, so that Belfry does not dictate my observability stack.
21. As a developer, I want the agent to ask before adding dependencies, so that I stay in control of them.
22. As a developer, I want only my local development configuration changed, so that production telemetry is unaffected.
23. As a developer whose project already exports elsewhere, I want to choose between redirecting and sending to both, so that I do not lose existing local telemetry.
24. As a developer, I want the agent to offer a short note in my agent instructions file, so that future agents know Belfry is connected.
25. As a developer running several worktrees, I want each to have a distinct Service namespace, so that their telemetry can be told apart.
26. As a developer or agent, I want one command that explains why telemetry is not arriving, so that I can find the broken step.
27. As a new user, I want an empty Workspace to show how to connect a Service, so that I can start without searching the documentation.

### Installing and updating skills

28. As a developer, I want to choose Claude, Codex, or OpenCode and a global or project install, so that the skills land where my agent reads them.
29. As a developer who manages skills in a dotfiles repository, I want to install into a directory I choose and keep my existing links, so that my setup stays intact.
30. As an agent, I want to install skills using flags alone, so that no prompt blocks me.
31. As a developer, I want to install the skills with `npx skills`, so that I can use the tool I already have.
32. As a developer, I want to update installed skills after upgrading the CLI without losing my edits, so that instructions and commands stay in step.

## Implementation Decisions

### Query API and Telemetry Store

- The CLI remains a client of the Query API. It never opens the Telemetry Store to answer a query.
- Trace text search also covers the exception type and exception message recorded on span events. Stack traces stay out of the index.
- The new index content applies to telemetry received after the upgrade. Existing records are not reindexed, because a large Store could delay Daemon startup. They age out through retention.
- The Query API gains one bounded endpoint that lists failure groups. It accepts a time range, a Service Filter, a limit, and a cursor, and follows the existing page envelope, validation, error codes, and signed-cursor rules.
- A failure is a span with OTLP status `ERROR`, or a log with severity 17 or higher. An exception event on a span without error status is not a failure.
- A span's failure message is its exception message, else its status message, else its operation name. A log's is its exception message attribute, else its body. Only the first line is used, with a fixed maximum length.
- Failures with the same Service and the same message form one group, across spans and logs. Messages are compared exactly; Belfry does not try to strip IDs or numbers from them.
- Each group returns the Service, message, exception type when known, counts of failing spans, failing logs, and distinct traces, first and last time seen, and the IDs of its latest record. Trace and span IDs are absent for uncorrelated logs.
- Groups are ordered by most recently seen. Failures stored before the upgrade still appear, using whichever of these message sources remains available.
- The endpoint follows the same path as the other queries: query worker, timeout, schema validation, typed client, and OpenAPI.

### Query commands

- The commands are:

  | Command | Answers |
  | --- | --- |
  | `services` | Which Services sent telemetry, with counts and last-seen time |
  | `errors` | Failure groups |
  | `traces` | Trace search |
  | `trace <trace-id>` | Span tree, failing spans, structural warnings, and correlated logs |
  | `span <trace-id> <span-id>` | One complete span |
  | `logs` | Log search, including by trace and span |
  | `log <log-id>` | One complete log |
  | `attributes [key]` | Filterable attribute keys, or the values of one key |

- Shared flags are `--since`, `--until`, `--service`, `--limit`, `--cursor`, `--wait`, and `--json`, wherever each applies. Search commands also expose the filters and sort orders the Query API already supports, with names that match it.
- `--since` and `--until` accept a duration before now, an ISO 8601 timestamp, or Unix nanoseconds. Relative values are resolved once, when the command starts. The default range is the configured interface default. A range beyond the configured lookback is an error that names the limit.
- `--service` is repeatable. It matches a name, `namespace/name`, or `namespace/name@environment` against the Services seen in the range, and selects every match. Output shows the full identities it selected. An unmatched value gives an empty result that lists the known Services.
- `--severity` accepts names such as `error` as well as numbers. `--attribute` is repeatable and supports the existing equals and contains operators.
- Help text for every command includes at least one realistic example. Help is the reference for flags, so the skills do not repeat it.
- The CLI's own spans and command names must not include IDs or other positional values.

### Output

- Text is the default whether or not output goes to a terminal. Color appears only in a terminal. The layout is stable for the same input.
- Text output puts errors first, shows local times with an offset and durations in readable units, and prints IDs in full. A resource and scope shared by several spans appears once per Service. Attribute values are printed plainly, without OTLP type wrappers.
- When a value is shortened or results are cut off, the output says so and gives the command that shows the rest. Nothing is dropped silently.
- `trace` shows a bounded number of correlated logs and the command for the remainder. It marks traces that are still active or were truncated.
- Text results end with a Workspace link. It uses a fixed time range, so it opens the same evidence later. Links are built with the shared Workspace URL module.
- `--json` prints exactly one Query API response, encoded as the API encodes it. `trace --json` returns trace detail; its logs come from `logs --trace <id> --json`. The Workspace link is omitted from JSON.
- Notices go to standard error, so standard output stays parseable. With `--json`, failures are printed to standard error as JSON with a code, a message, and a suggested command when there is one.
- Exit code `0` means the query ran, including when it found nothing. `3` means `--wait` timed out. `1` means any other failure.

### Waiting

- `services`, `errors`, `traces`, and `logs` accept `--wait <duration>`. The command returns when at least one result matches. On timeout it prints the empty result and exits with `3`.
- The start of the range stays fixed while waiting and the end moves forward. Service values are matched again on every attempt, because a new Service may not exist yet.
- Without `--wait`, an empty result states the range and filters used, and when each selected Service last sent anything within the maximum lookback.
- To check that a change works, an agent waits for the expected trace first and then checks `errors`. Waiting on `errors` alone cannot prove success. The Debugging Skill teaches this order.

### Daemon handling

- Query commands use a verified running Daemon of any Belfry version. They never stop or replace it.
- If the Daemon is stopped, they start it and print a notice that telemetry sent while it was stopped was not received.
- This needs a Daemon operation that adopts any verified version and starts one only when none is running. It must hold when two commands race to start. `belfry`, `belfry web`, and `belfry daemon start` keep their current replacement behavior.
- If a running Daemon lacks an endpoint or returns a response the CLI cannot decode, the command fails, names both versions, and gives the restart command.
- An unverified process on the port remains a failure, as today.

### Doctor

- `belfry doctor` only diagnoses. It does not start the Daemon, change configuration, or write telemetry.
- It checks configuration, Daemon state and version, health gates, rejected and undecodable requests, recent ingestion diagnostics, Services seen and their last-seen times, records without a Service name, and installed skills that are outdated or edited.
- It also checks the standard OTLP variables in the current environment, and flags a wrong endpoint, an unsupported protocol, or a disabled exporter. It states that this reflects only the shell it runs in.
- `--service` limits the arrival checks to one Service and fails if that Service has sent nothing in the range.
- Each check reports pass, warning, or failure. Warnings and failures include the next step. `--json` returns the same checks. The exit code is `1` if any check fails.

### Skills

- `belfry-setup` and `belfry-debug` replace the current combined skill. `belfry-debug` keeps its name.
- **Setup Skill:** states what Belfry needs: OTLP over HTTP for traces and logs, a clear Service identity, logs emitted within their span context, and a flush before short-lived processes exit. It names no preferred framework and contains no framework examples.
- When a project has no OpenTelemetry, the agent chooses an approach that suits the project's language and conventions, and asks before adding dependencies.
- The Belfry connection goes in the project's existing local development configuration. Production configuration is untouched. If the project already exports elsewhere, the agent asks whether to redirect or send to both locally.
- Parallel worktrees each get a distinct Service namespace.
- With the developer's approval, the agent adds a short note to the project's agent instructions file. Setup is complete only when `belfry doctor --service` passes and a real operation from the project has been found in Belfry.
- **Debugging Skill:** teaches the loop: record a start time, exercise the application, wait for the expected telemetry, check errors, open a trace, follow its logs, change the code, and repeat. It teaches how to interpret results, separates evidence from hypotheses, and hands off to the Setup Skill when telemetry is missing.
- Neither skill repeats command help. Hand-written HTTP requests are removed. Each skill states the minimum CLI version it needs and checks it first, which covers installs made through `npx skills`.

### Skill installation

- Both skills ship in the npm package, copied from their single source in the repository. Release verification checks that they are present.
- `belfry skills install` installs both skills. In a terminal it asks for the agents, then global, project, or a custom directory. Each choice also has a flag. Without a terminal, missing choices are an error that names the flags.
- Claude uses `.claude/skills`. Codex and OpenCode share `.agents/skills`. Global installs use the same paths in the home directory, and project installs use the repository root. A custom directory receives the skill folders directly, once, whichever agents were chosen.
- Files are copied. An existing linked directory is followed, not replaced, and two destinations that resolve to one place are written once. Output shows the real path. A broken link is an error.
- Belfry records each destination and the installed content in its machine state. `belfry skills update` refreshes every recorded copy that has not been edited. Edited copies, and skills of the same name that Belfry did not install, are skipped unless `--force` is given. Missing destinations are reported and forgotten.
- `npx skills add endalk200/belfry` must offer only the two Belfry skills. Internal development skills are marked internal; `turborepo` currently is not.

### Browser Workspace

- When the retained history holds no telemetry, the empty state shows how to connect a first Service: the OTLP settings for the current endpoint, `belfry skills install`, and `belfry doctor`.
- The existing empty results for filters and time ranges are unchanged.

### Writing and testing the skills

- Whoever writes the skills must first read the `writing-for-agents` skill and its skill-mechanics reference completely, and follow both. If they are not available, stop and report it.
- The skills are written after the commands they describe work. They are then tested and revised in a loop, using these scenarios:

  | Skill | Scenario | Passes when |
  | --- | --- | --- |
  | Setup | JavaScript project without OpenTelemetry | The agent asks before adding dependencies, and a real operation arrives with a clear identity and correlated logs |
  | Setup | Python project without OpenTelemetry | Same as above |
  | Setup | Project already exporting elsewhere | The agent asks whether to redirect or send to both, and production configuration is unchanged |
  | Debugging | Planted error | The agent names the cause and cites the trace |
  | Debugging | Slow request | The agent names the responsible span |
  | Debugging | Failure visible only in logs | The agent finds it and names the cause |
  | Debugging | Missing telemetry | The agent reports missing data and finds the broken step |
  | Debugging | Healthy application | The agent reports that nothing is wrong, citing the telemetry that shows it |

- Each run uses a fresh agent that receives only a realistic task. It works in a copy of the sample project outside this repository and cannot see the planted cause, the pass conditions, or earlier runs.
- Every scenario is first run without the skill, to record a baseline. An instruction that does not improve on the baseline is removed.
- After each failure, the author identifies the instruction responsible, revises it, and runs again. The work is finished when every scenario passes three times in a row on both Claude Code and Codex with the same final skill text.
- Where the outcome is checkable, scripts decide it, such as what reached the Store or which files changed. A reviewer judges diagnoses against the pass condition.
- Scenarios, sample projects, and a short results summary stay in the repository. They run by hand, not in CI. Sample projects are not part of the Bun workspace.

### Delivery

- The work lands in this order, and each stage is releasable: exception search and failure groups; query commands; `doctor`; skills and their installer; empty-Workspace guidance. Workspace links ship with the query commands.
- Each release-worthy stage includes a changeset. The README, documentation index, query, API, operations, and testing documents, and the verification recipes are updated with the behavior they describe.

## Testing Decisions

A good test runs a command or sends a request the way a user would, then checks
what comes out. It does not check internal calls or how the output was assembled.

| Seam | Catches | Misses |
| --- | --- | --- |
| **CLI against a real, disposable Daemon** (main seam). Tests send OTLP over HTTP, run a command, and check standard output, standard error, and exit code. | Flags, time and Service matching, output, JSON fidelity, waiting, Daemon handling, doctor, skill installation, and every layer below | Browser behavior, npm packaging, how well agents understand the output |
| **Telemetry Store with a temporary database** (existing) | Exception indexing, failure grouping, pagination, and upgrading a Store created by an earlier version | HTTP and CLI behavior |
| **Browser workflows** (existing) | Empty-Workspace guidance, and that Workspace links open the right record | Real Daemon responses |
| **Packed npm artifact** (existing) | Bundled skills and an install from the published package | Query behavior |
| **Skill scenarios** (new) | Whether real agents set up and debug correctly | Not deterministic, so not a regression gate |

- Prior art: the Daemon and Storage suites already run Bun subprocess harnesses against real listeners and temporary databases. The CLI suite covers parsing and failure reporting with substitute services, and remains the place for prompt behavior.
- Main-seam cases must include: telemetry arriving after `--wait` begins, a Service first seen while waiting, a wait timeout, no matches, truncated results followed by the suggested command, two Services sharing a name, one message failing across several spans and logs, a stopped Daemon, a running Daemon of another version, and two commands starting the Daemon at once.
- Installer cases must include: linked directories, two destinations resolving to one, an edited copy, a skill Belfry did not install, a broken link, and missing choices without a terminal.
- The failure-group query joins the existing benchmark and meets the current recent and indexed query thresholds.
- Skill scenarios and live checks use the repository's verification harness, never the developer's own Daemon or Store. The harness needs a way to launch without Chrome, and a `belfry` command that agents can run normally while it stays confined to the disposable instance.
- Before each stage is called done, run formatting, type checks, lint, and the full test suite, then verify the behavior live by following the verification guide.

## Out of Scope

- An MCP server. It is deferred, as recorded in ADR 0012.
- Runs: isolating the telemetry of one execution, including a `belfry run` command. Distinct Service namespaces cover parallel worktrees for now.
- Masking or hiding sensitive values. Belfry is a local tool, so do not add masking, a reveal option, or notices about it to the CLI, code, or skills.
- Filtering or searching by resource attributes. They remain visible in span and log detail.
- Metrics, OTLP/gRPC, live tailing, and arbitrary SQL.
- A browser view for failure groups, and a wider review of the Workspace's design.

## Further Notes

- During the design session, the verification harness failed to launch twice because Chrome did not open its debugging port. The cause was not investigated. The option to launch without Chrome removes that dependency for CLI and skill work.
- For the same reason, the size of today's trace responses was not measured. The repetition described above comes from the response schema.
- The full skill matrix is 48 passing runs, plus baselines and any runs that fail along the way. Expect this stage to use the most tokens.
- Skills installed through `npx skills` come from the repository's default branch, which can be ahead of the published CLI. The version check in each skill is what protects those users.
