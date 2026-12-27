<img src="assets/brand/belfry-icon.svg" alt="" width="64" height="64">

# Belfry

Belfry is a local-only OpenTelemetry workbench for debugging software during
development. One Bun Daemon receives traces and logs over OTLP/HTTP, stores them
in SQLite, and serves an interactive browser Workspace.

> Belfry is intentionally not deployable. It has no remote bind mode,
> authentication, multi-user isolation, alerting, or high-availability design.
> Use a production observability backend outside local development.

## Requirements and installation

Belfry requires Bun 1.3 or newer. The published CLI is a bundled npm package
with no runtime npm dependencies and does not run under Node.js.

```sh
bun add --global @belfry/cli
belfry
```

Bare `belfry` starts or adopts the one machine-wide Daemon and opens
`http://127.0.0.1:4318/traces`. Closing the browser does not stop ingestion.
Use `belfry web --no-open` when you only want the URL.

## Send local telemetry

Configure an OpenTelemetry SDK to export to Belfry:

```sh
export OTEL_SERVICE_NAME=my-service
export OTEL_RESOURCE_ATTRIBUTES='service.namespace=shop,deployment.environment.name=development'
export OTEL_EXPORTER_OTLP_ENDPOINT=http://127.0.0.1:4318
export OTEL_EXPORTER_OTLP_PROTOCOL=http/protobuf
export OTEL_TRACES_EXPORTER=otlp
export OTEL_LOGS_EXPORTER=otlp
```

Trace exporters use `/v1/traces`; log exporters use `/v1/logs`. Belfry accepts
OTLP protobuf and JSON, with optional gzip. A `200` response means the SQLite
transaction committed, not merely that the request entered an in-memory queue.

The browser Workspace provides:

- recent trace and log search with Service, status, duration, severity,
  full-text, and scalar-attribute filters;
- cross-Service trace waterfalls and structural warnings;
- complete span and log details with trace/span log correlation;
- URL-addressable Workspace state, bounded pagination, and live refresh;
- ingestion health, diagnostics, a typed Query API, and `/openapi.json`.

## Read telemetry from the terminal

```sh
belfry services                                   # what is sending telemetry
belfry traces --service checkout --since 2m --wait 10s
belfry errors --since 5m                          # failures, grouped by message
belfry trace <trace-id>                           # failing spans, span tree, and logs
belfry logs --severity warn --text "card declined"
belfry span <trace-id> <span-id>                  # one span in full
belfry log <log-id>                               # one log in full
belfry attributes http.route                      # what can be filtered
```

`--since` and `--until` take a duration before now (`5m`) or an ISO 8601 time.
`--service` takes a name, `namespace/name`, or `namespace/name@environment`.
Each command explains its flags with `--help`.

Applications send telemetry in batches, so an immediate search can come back
empty. `--wait` allows for that. An empty result says what was searched and when
each Service last sent anything, so missing telemetry does not look like success.

For scripts, `--json` prints the exact Query API response on standard output.
Notices and errors go to standard error. The exit code is `0` when the query ran,
`3` when `--wait` timed out, and `1` for any other failure.

If telemetry is not arriving, `belfry doctor` finds the broken step. Add
`--service <name>` to check one application.

## Use Belfry with coding agents

Two skills teach coding agents to use these commands:

- [`belfry-setup`](skills/belfry-setup/SKILL.md) connects a project to Belfry and
  proves that its telemetry arrives. How the project is instrumented stays the
  project's choice.
- [`belfry-debug`](skills/belfry-debug/SKILL.md) checks changes and investigates
  failures with the telemetry that the application recorded.

```sh
belfry skills install                             # asks which agents, and where
belfry skills install --agent claude --project
belfry skills install --agent codex --agent opencode --global
belfry skills install --directory ~/dotfiles/.agents/skills
belfry skills update                              # after upgrading Belfry
```

The installed copies match your Belfry version. Existing links are followed, and
copies you edited are kept unless you add `--force`. You can also install them
with `npx skills add endalk200/belfry`, which takes the latest version from this
repository.

## Operate the local Daemon

```sh
belfry daemon status --json
belfry daemon restart
belfry daemon stop

belfry database path
belfry database stats --json
belfry database checkpoint
belfry database vacuum
belfry database reset --yes
```

Checkpoint, vacuum, and reset require the verified Daemon to be stopped. Reset
is confirmation-gated, securely deletes retained telemetry, and compacts the
database. Default retention is seven days or one GiB of live SQLite pages.

## Configure Belfry

```sh
belfry config init
belfry config validate
belfry config path
```

Configuration precedence is environment, `~/.belfry/config.toml`, then built-in
defaults. Unknown TOML sections and keys are rejected with typo suggestions.
The generated starter file documents every supported setting, including
request/queue limits, writer and shutdown timeouts, query bounds, retention,
and browser preferences.

The Daemon only binds to `127.0.0.1`, `localhost`, or `::1`. It also rejects
non-loopback HTTP `Host` values and non-loopback browser origins. Browser SDKs
running on a local development origin can export directly; requests from remote
websites are rejected.

## Data and durability

Telemetry often contains credentials, cookies, personal data, SQL, prompts,
and request bodies. Belfry never uploads records, keeps state files private to
the local user, and excludes credential-like keys from automatic search
indexes, but source instrumentation remains responsible for redaction.

SQLite runs in WAL mode with `synchronous=NORMAL`, chosen for a responsive local
debugging loop. Committed writes recover across normal process crashes; the most
recent transaction can be lost during an operating-system crash or power loss.
Belfry is therefore persistent local tooling, not a production durability
boundary. `database stats` reports both live database bytes and the total
database/WAL/shared-memory file footprint.

## Develop and release

```sh
bun install
bun run format
bun run check-types
bun run lint
bun run test
bun run build
bun run release:verify
bun run release:smoke
```

To work on the Workspace with realistic data, fill the running Daemon with demo
traces and logs:

```sh
bun run seed          # last 24 hours; add --days 4 for more history
bun run seed --live   # also keep sending new traffic until Ctrl+C
```

Then, in another terminal, open the web app with hot reload against that Daemon:

```sh
bun run dev:web
```

> Seeding writes to your real Telemetry Store, at roughly 200–250 MB per day of
> history. If that takes the Store over its size limit, retention deletes the
> oldest telemetry, including your own.

The seeder never deletes anything itself. Nearly all demo data is under the
`demo-shop` namespace, and a later run skips what is already stored. Run one
seeder at a time, because overlapping runs can store the same logs twice.

Start with the [documentation index](docs/00-index.md),
[operations and security guide](docs/11-operations-security.md), or
[release guide](docs/how-tos/release-pipeline.md). The package includes the MIT
license, third-party notices and license texts, and a CycloneDX SBOM.
