# Read telemetry from the terminal

A developer or coding agent searches and opens telemetry with `belfry` commands, waits for telemetry that is still on its way, learns why a result is empty, and installs the skills for coding agents.

## Sub-features

- `terminal-search` lists Services, grouped errors, traces, logs, and attributes, with filters.
- `terminal-detail` shows one trace, span, or log.
- `terminal-wait` waits for a match, and exits with code 3 when none comes.
- `terminal-empty` says whether nothing matched or nothing arrived.
- `terminal-json` prints the exact Query API response, and failures as JSON on standard error.
- `terminal-link` opens the same evidence in the Workspace.
- `terminal-doctor` finds the step that keeps telemetry from arriving.
- `terminal-skills` installs and updates the skills.

## How to get to it (user POV)

- Run `belfry services`, `errors`, `traces`, `trace`, `span`, `logs`, `log`, or `attributes`.
- Run `belfry doctor`.
- Run `belfry skills install` or `belfry skills update`.
- Open the link that a command prints last.

## Driving it with verify.ts

Preconditions:

- A seeded run is healthy, and it was launched less than 15 minutes ago. Only the last block needs Chrome.

- **Search and detail.** Find the fixture's failure, then open its trace. The group names the latest trace, and the trace shows both failing spans and the log.

  ```sh
  v belfry errors --service belfry-acceptance/frontend | grep "latest: belfry trace 11111111111111111111111111111111"
  v belfry traces --text "reserve inventory" | grep "trace 11111111111111111111111111111111"
  v belfry logs --trace 11111111111111111111111111111111 | grep "ERROR belfry-acceptance/inventory@test"
  v belfry trace 11111111111111111111111111111111 > /tmp/belfry-trace.txt
  grep "ERROR reserve inventory" /tmp/belfry-trace.txt
  grep "inventory.sku: BELFRY-42" /tmp/belfry-trace.txt
  v belfry span 11111111111111111111111111111111 3333333333333333 | grep "parent: 2222222222222222"
  ```

- **Wait.** Wait for a Service that never sends. The command says so and exits with code 3.

  ```sh
  code=0
  v belfry traces --service volcano --wait 1s > /tmp/belfry-wait.txt || code=$?
  test "$code" -eq 3
  grep 'No Service matches "volcano"' /tmp/belfry-wait.txt
  ```

- **JSON.** Compare a command with the API. The bodies are identical.

  ```sh
  v belfry trace 11111111111111111111111111111111 --json > /tmp/belfry-cli.json
  curl -sS "$(v endpoint)/api/traces/11111111111111111111111111111111" > /tmp/belfry-api.json
  test "$(cat /tmp/belfry-cli.json)" = "$(cat /tmp/belfry-api.json)"
  ```

- **Doctor.** Check a Service that sends, then one that does not. The second exits with code 1 and names the failed check.

  ```sh
  v belfry doctor --service belfry-acceptance/inventory | grep "is linked to a trace"
  code=0
  v belfry doctor --service volcano > /tmp/belfry-doctor.txt || code=$?
  test "$code" -eq 1
  grep "FAILED   arrival" /tmp/belfry-doctor.txt
  ```

- **Skills.** Install globally, which means the run's own home directory. Both skills are written there, and a second install finds them up to date.

  ```sh
  v belfry skills install --agent claude --global | grep "Installed belfry-debug"
  v belfry skills install --agent claude --global | grep "belfry-debug is up to date"
  ```

- **Open the printed link.** Open the link from `belfry trace`. The Workspace shows that trace and keeps it open.

  ```sh
  LINK="$(v belfry trace 11111111111111111111111111111111 | sed -n 's|^Open in the browser: http://[^/]*||p')"
  v browser goto "$LINK"
  v browser expect --role heading --name "Span waterfall"
  sleep 3
  v browser expect --role heading --name "Span waterfall"
  v browser capture terminal-commands/opened-link
  ```

## Gotchas

- `v belfry` returns the command's own exit code, so an expected failure stops a block that starts with `set -e`. Capture the code as above.
- `v belfry` merges nothing: results are on standard output, and notices and failures are on standard error.
- A Service that sends its first telemetry after a search began is found only with `--wait`.
- `belfry skills install` without flags asks questions in a terminal, and fails with instructions anywhere else. `v belfry` is never a terminal.
