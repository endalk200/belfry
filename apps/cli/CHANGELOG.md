# @belfry/cli

## 0.2.0

### Minor Changes

- c267637: Read telemetry from the terminal, on your own or through a coding agent. `belfry services`, `errors`, `traces`, `trace`, `span`, `logs`, `log`, and `attributes` search and show what your applications sent, with `--wait` for telemetry that is still on its way and `--json` for scripts. `belfry doctor` finds out why telemetry is not arriving.
  
  `belfry skills install` adds two skills to Claude, Codex, or OpenCode: `belfry-setup` connects a project, and `belfry-debug` investigates with its telemetry. They replace the single `belfry-debug` skill.
  
  Searching traces by text now finds exception types and messages in telemetry received from this version on. An empty browser Workspace shows how to connect a first Service. A mistyped flag no longer prints a stack trace.

### Patch Changes

- e99bcfb: Report a crashed query worker right away as unavailable instead of a slow query. `belfry config validate` now rejects out-of-range values in the config file even when an environment variable overrides them. When the selected span is no longer in a trace, the browser Workspace selects the failed or root span instead of the first one.

## 0.1.6

### Patch Changes

- 6977222: Keep the trace waterfall in view while you inspect spans and correlated logs. The browser Workspace adds light and dark themes, Service highlighting, and a compact layout for narrow screens.

## 0.1.5

### Patch Changes

- 2966f6d: Replace the Belfry bell logo, favicons, and Apple touch icon with a new mark that draws the bell from signal bars.

## 0.1.4

### Patch Changes

- 83c9136: Run on the stable Effect `4.2.1` release and OpenTelemetry JS SDK 3. Commands behave as before; Belfry's own successful CLI and Daemon spans now report status `Unset` instead of `Ok`.

## 0.1.3

### Patch Changes

- a234427: Add the Belfry bell logo to the web Workspace command bar and serve matching favicons and an Apple touch icon.
- Update bundled dependencies to clear security advisories, including Effect `4.0.0-beta.103`, `toml` 5.0.1 and `ws` 8.23.1.

## 0.1.2

### Patch Changes

- 0a9a269: Simplify trace and log detail headings by consolidating trace context and removing redundant section labels.

## 0.1.1

### Patch Changes

- f970ef9: Recover automatically when upgrading from older Belfry Daemon identity formats.

  - Verify and replace legacy machine-wide Daemons without requiring manual lock cleanup.
  - Version the Daemon registry format while retaining strict readers for previously released identities and health responses.
  - Load workspace development sources consistently when running the repository CLI.

## 0.1.0

### Minor Changes

- 95f9060: Launch Belfry's local-only observability workbench for application development.

  - Replace the early Node.js configuration CLI with a Bun-powered local daemon and browser Workspace.
  - Receive OTLP/HTTP traces and logs, persist them in a local SQLite store, and correlate logs with traces and spans.
  - Add daemon lifecycle, database inspection and reset commands, bounded retention, search, filters, and diagnostics.
  - Make bare `belfry` start the local daemon and open the browser Workspace.

  This release changes the required runtime from Node.js to Bun. Stop any running Belfry process from an earlier installation and reinstall the CLI with Bun before upgrading.

## 0.0.1

### Initial Release

- Rename the published package to `@belfry/cli` and expose the `belfry` executable.
- Rename the default config path to `~/.belfry/config.toml`.
- Rename Belfry environment variables to `BELFRY_CONFIG_PATH`, `BELFRY_TELEMETRY`, and `BELFRY_OTLP_ENDPOINT`.
- Keep the Belfry CLI package bundled without runtime npm dependencies.
