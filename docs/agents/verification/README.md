# Verify Belfry

Drive Belfry the way a developer does and capture evidence that a behavior works. Feature recipes live in the [feature map](features/README.md). Run Doctor before the first drive and again after anything surprising.

The primary surface is the browser Telemetry Workspace. The `belfry` CLI, the OTLP/HTTP receiver, and the Query API are the others, and one harness, `scripts/verify.ts`, drives them all.

> **Never run `belfry`, `bun run belfry`, `bun run cli`, `bun run seed`, or `bun run acceptance:fixture` directly to verify something.** They act on the machine-wide Daemon at `127.0.0.1:4318` and the developer's real Telemetry Store. `daemon start` even replaces a running Daemon of another version. Go through `verify.ts`, which isolates everything.

## Launch

Run every command from the repository root. Pick a short run name (lower-case letters, digits, hyphens) and start each shell call with these three lines, because settings and functions do not survive between calls. Without the first line, a block can exit `0` after a check in it failed.

```sh
set -euo pipefail
RUN=my-run
v() { docs/agents/verification/scripts/verify.ts "$RUN" "$@"; }
v launch
```

On a fresh checkout, run `bun install --frozen-lockfile` first. Google Chrome must be installed; Playwright's own Chromium is the fallback.

Launch takes about 5 seconds, or up to 30 when several runs launch at once. It copies the current sources to a new scratch directory and builds them there, starts a Daemon there on a free port (which creates and migrates an empty Telemetry Store), starts a headless Chrome, and sends seed telemetry:

- **Fixture:** one trace with fixed IDs, `POST /checkout`, described in the [baseline](features/README.md#baseline-preconditions).
- **Demo traffic:** 72 minutes of `demo-shop` traces and logs, including large, broken, and unfinished traces.

Use `v launch --no-browser` when you only drive the CLI, the API, or telemetry. It starts no Chrome.

Use `v launch --empty` to skip the seed telemetry, for empty states and ingestion.

Ready when: Launch prints `Healthy.` and exits `0`. It runs Doctor itself. When it fails, it cleans up after itself and prints the reason; launch again under a new name.

Launch records the commit, a fingerprint of the sources, the port, and the scratch directory in `.verification/<run>/run.json`. The Daemon and Chrome carry that unique scratch path in their command lines, which is how Doctor and Cleanup recognize them.

Launch never writes to the checkout's `dist` directories, which a Daemon started from source serves to the developer. The build is separate, so later edits never reach a running instance. After changing code, launch a new run. Runs are independent: any number can be up at once, each with its own Store, port, and browser.

## Doctor

```sh
v doctor
```

Healthy when: every line starts with `ok` and the exit code is `0`. It checks that this run's own Daemon owns the port, that writes and reads are ready, that the build matches the current sources, that `/traces` serves the Workspace, that the fixture trace is stored, and that Chrome is reachable, unless the run was launched without one. There is no authentication to check: Belfry only accepts loopback requests.

## Drive

### Browser

`v browser steps` runs one action per line in the run's Chrome and stops at the first failure with exit code `1`. It checks the syntax and arguments of every step before running any:

```sh
v browser steps <<'STEPS'
goto /traces
fill --role textbox --name "Search traces" "reserve inventory"
press Enter
click --in region=Results --role button --name "Open trace POST /checkout"
expect --role heading --name "Span waterfall"
capture trace/opened
STEPS
```

The page keeps its state between commands, so a journey can alternate browser steps with CLI commands. `v browser <action> ...` runs a single action.

| Action | Does |
| --- | --- |
| `goto <path>`, `reload`, `back`, `forward` | Navigate. `goto` takes a path on the run's endpoint, and fails on an HTTP error. |
| `click`, `check`, `uncheck` `<target>` | Act on one element. |
| `fill <target> <text>`, `select <target> <option value>` | Set a field. |
| `press <key>` | Send a key to the focused element, such as `Enter`, `Escape`, or `/`. |
| `resize <width> <height>` | Set the viewport until the next `resize`. The default is 1440 by 1000. |
| `expect <target> [condition]`, `expect --url <regex>` | Wait up to 6 seconds for a condition. |
| `snapshot` | Print the accessibility tree. Use it to find names. |
| `capture <feature>/<state>` | Save a screenshot and an accessibility snapshot as evidence. |

A target is `--role <role> --name <name>`, `--label <text>`, `--text <text>`, or `--css <selector>`. Names match any part of the text unless you add `--exact`. Narrow a target with `--in <role>=<exact name>` or `--nth <index>`. Acting on several matches at once is an error.

`expect` checks one condition: at least one match is visible (the default), `--hidden` (no match is visible), `--contains <text>`, `--value <text>`, `--attribute <name>=<value>`, `--count <number>`.

### CLI, API, and telemetry

- `v belfry <args...>` runs the CLI with the run's isolated `HOME`, state, and port, and returns its exit code. Example: `v belfry daemon status --json`.
- `v api <METHOD> <path> [json]` calls the Query API or OTLP receiver. It prints the body on stdout and the status on stderr, and exits `1` outside the 2xx range. `{from}` and `{to}` become nanosecond bounds for the last hour. Example: `v api GET '/api/services?fromNs={from}&toNs={to}&limit=100'`.
- `v bin` prints a directory with a `belfry` command confined to this run. Put it first on the `PATH` of something that calls `belfry` itself, such as a coding agent. Check that launch succeeded first, or its calls reach the installed Belfry.
- `v endpoint` prints the base URL, for `curl` or an SDK under test.
- `v fixture` exports the fixture trace through the OpenTelemetry SDK, stamped with the current time.
- `v seed [--days N] [--live]` sends demo traffic. `--live` keeps sending until interrupted, or until Cleanup when it runs in the background.

## Evidence

Proof for a run lands in `.verification/<run>/`, which Git ignores:

- `transcript.log`: every harness command with its output and exit code, recorded automatically, starting with Launch.
- `<feature>/<state>.png` and `.aria.yml`: what `capture` saved. The first line of the `.aria.yml` file is the URL.
- `opened-urls.log`: the URLs `belfry` asked the desktop to open.
- `run.json`: what was tested, and when it was launched and cleaned up.

When you collect proof:

- Drive the real user path: the UI, command, or endpoint a user reaches.
- Capture the action and the resulting state, not only the final screen.
- Verify side effects alongside what is visible: read stored telemetry back through `v api`, and Daemon state through `v belfry daemon status`.
- Mock only where a production boundary already isolates the external system. The one stand-in here is the desktop's URL opener, which records the URL instead of opening the developer's browser.
- Look at the screenshots. A passing `expect` says nothing about layout.
- `bun run --filter @belfry/web test` answers the browser's requests from fixtures. It is not evidence that the Workspace works against a real Daemon.

## Cleanup

```sh
v cleanup
```

Cleanup stops the Daemon, Chrome, and any seeder that carry this run's scratch path, deletes the scratch directory with its Store, and lists the evidence. It works after a failed or interrupted Launch, and running it twice is safe. Evidence stays in `.verification/<run>/`, so a run name cannot be reused until you delete that directory.

Always clean up, also after a failure. The Daemon and Chrome keep running after your shell exits.

## Helpers

The harness lives in `docs/agents/verification/scripts/`. `bun run lint` and `bun run format` cover it, but `bun run check-types` does not.

- `verify.ts`: launches, checks, drives, and cleans up a run. Run `docs/agents/verification/scripts/verify.ts <run> <command>`. The commands are `launch`, `doctor`, `endpoint`, `bin`, `belfry`, `api`, `fixture`, `seed`, `browser`, and `cleanup`.

It sends telemetry with the repository's own `scripts/seed-telemetry.ts` and `scripts/otel-sdk-fixture.ts`. Changing what those send can break recipes that name their data.
