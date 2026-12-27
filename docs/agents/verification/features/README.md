# Belfry verification map

This directory is the maintained source for verifying the user-facing behavior of Belfry. Read the index before driving the app, then use the matching feature file as the recipe.

## Baseline preconditions

- Launch a run as the [runbook](../README.md#launch) describes, and require `Healthy.` from Doctor.
- Drive only a run you launched. Never drive the Daemon at `127.0.0.1:4318`: it holds the developer's real telemetry.
- Start each shell call with these lines, with your own run name. The recipes use both `v` and `$RUN`, and `set` is what makes a failed check fail its block:

  ```sh
  set -euo pipefail
  RUN=my-run
  v() { docs/agents/verification/scripts/verify.ts "$RUN" "$@"; }
  ```

A seeded run holds this fixture trace, and its values do not vary between runs:

| Record | Values |
| --- | --- |
| Trace | ID `11111111111111111111111111111111`, status error, 2 spans, 2 Services |
| Root span | `POST /checkout`, ID `2222222222222222`, Service `belfry-acceptance/frontend · test` |
| Child span | `reserve inventory`, ID `3333333333333333`, Service `belfry-acceptance/inventory · test`, attribute `inventory.sku=BELFRY-42`, 1 event, 1 link |
| Log | `inventory reservation declined`, severity 17 (error), on the child span |

It also holds `demo-shop` traffic. Which demo traces exist depends on the clock, so assert on names and structure, never on their counts or IDs. Each of the awkward cases that recipes name appears at least once.

## Driving conventions

- Start every recipe from the baseline state unless its preconditions say otherwise. Each recipe begins with `goto`, which resets filters and selection.
- Run the code blocks of a recipe in order, each after the lines from the baseline. A block exits non-zero as soon as a check fails.
- Prefer ARIA roles and accessible names over CSS selectors or DOM position. The two filter menus are the exception: their `summary` elements have no role, so match their `aria-label`.
- Scope result rows with `--in region=Results`. Active filter chips repeat the search text, so an unscoped name can match a chip's `Remove filter` button.
- Do not write a negative check as `! command`. It passes for any failure, and `set -e` ignores it. Assert the exact status or message instead.
- Treat every command as literal. Keep quoted names and flags unchanged.
- Expect live refresh: results reload every 2 seconds, and `from` and `to` in the URL move with them. Never assert on those two parameters.

## Proof and skip reporting

- UI proof includes the screenshot and accessibility snapshot from `capture`.
- CLI and API proof is the command, output, and exit code in `transcript.log`.
- Mutation proof includes a read-only second view of the stored value.
- Record the feature ID and entry point used with every artifact.
- Report an unreachable path with the attempted command and the unmet precondition.
- Report each entry point as verified only through that entry point.

## Feature entry contract

Each feature file starts with an H1 title and one paragraph describing the user-visible behavior. It then uses exactly four H2 sections in this order.

1. `Sub-features` lists short IDs with one line for each behavior.
2. `How to get to it (user POV)` lists every user entry point.
3. `Driving it with verify.ts` starts with `Preconditions:` and uses labeled bullets that pair each user action with an exact command and observable result.
4. `Gotchas` lists traps that can waste or invalidate a verification run.

Keep implementation details out of the map. Name only user paths, stable handles, required state, commands, and observable proof.

## Features

- [Run the Daemon and open the Workspace](./run-daemon.md) covers starting, adopting, restarting, and stopping the Daemon, and opening the Workspace from the terminal.
- [Receive telemetry](./receive-telemetry.md) covers OTLP export by SDK, JSON, and protobuf, live arrival in the Workspace, rejected payloads, and diagnostics.
- [Search and filter telemetry](./search-telemetry.md) covers text, Service, status, severity, attribute, range, and sort controls for traces and logs, and shareable URLs.
- [Read telemetry from the terminal](./terminal-commands.md) covers the search and detail commands, waiting, empty results, JSON, `belfry doctor`, and installing skills.
- [Inspect a trace](./inspect-trace.md) covers the waterfall, the span inspector, structural warnings, large traces, and narrow screens.
- [Follow trace and log correlations](./follow-correlations.md) covers moving between traces, spans, and their logs in both directions.

Not mapped yet: `belfry database` maintenance, `belfry config`, pausing and manual refresh, the theme switch, and pane resizing. Drive them with `v belfry` and `v browser`, and add a file when you do.
