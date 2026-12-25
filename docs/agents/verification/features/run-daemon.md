# Run the Daemon and open the Workspace

A developer starts Belfry from the terminal, gets the URL of the Telemetry Workspace, and controls the one background Daemon. Starting it again adopts the Daemon that is already running, and stored telemetry survives a restart.

## Sub-features

- `daemon-open` starts or adopts the Daemon and opens the Workspace in the browser.
- `daemon-no-open` prints the Workspace URL without opening a browser.
- `daemon-adopt` reuses a running Daemon instead of starting a second one.
- `daemon-status` reports the state for people and for scripts, with a matching exit code.
- `daemon-restart` replaces the process and keeps stored telemetry.
- `daemon-stop` ends the process and frees the port.
- `daemon-serve` runs the Daemon in the foreground.

## How to get to it (user POV)

- Run `belfry` or `belfry web`.
- Run `belfry web --no-open`.
- Run `belfry daemon start`, `status`, `restart`, `stop`, or `serve`.

## Driving it with verify.ts

Preconditions:

- A seeded run is healthy, and its Daemon is running.
- No earlier command in this run used bare `belfry` or `belfry web`, so `opened-urls.log` does not exist yet.

- **Status.** Ask for the state. The JSON has `"state":"running"` and the run's endpoint, and the exit code is `0`.

  ```sh
  v belfry daemon status --json | grep '"state":"running"'
  ```

- **Adopt.** Start it again. The output has `"adopted":true` and the PID that status reported.

  ```sh
  before=$(v belfry daemon status --json | grep -o '"pid":[0-9]*')
  v belfry daemon start --json | grep '"adopted":true' | grep "$before,"
  ```

- **Restart.** Restart, then read the fixture trace back. The PID changes, and the trace still has `"rootOperation":"POST /checkout"`.

  ```sh
  before=$(v belfry daemon status --json | grep -o '"pid":[0-9]*')
  v belfry daemon restart | grep '^Restarted Belfry Daemon'
  after=$(v belfry daemon status --json | grep -o '"pid":[0-9]*')
  test "$after" != "$before"
  v api GET /api/traces/11111111111111111111111111111111 | grep -o '"rootOperation":"POST /checkout"'
  ```

- **Stop.** Stop it and ask again. Status prints `Belfry Daemon is stopped.` and exits `1`, and `curl` exits `7` because the endpoint refuses connections.

  ```sh
  v belfry daemon stop | grep '^Stopped Belfry Daemon'
  code=0; output=$(v belfry daemon status 2>&1) || code=$?
  test "$code" = 1
  printf '%s\n' "$output" | grep '^Belfry Daemon is stopped.$'
  code=0; curl -s "$(v endpoint)/api/health" || code=$?
  test "$code" = 7
  ```

- **Start without a browser.** Run `web --no-open` while stopped. It prints the URL, the Daemon runs, and no URL was opened.

  ```sh
  v belfry web --no-open | grep "^Belfry web Workspace: $(v endpoint)/traces$"
  v belfry daemon status
  test ! -e ".verification/$RUN/opened-urls.log"
  ```

- **Open the Workspace.** Run bare `belfry`, then `belfry web`. Each prints the same URL and asks the desktop to open it, so the log holds it twice.

  ```sh
  v belfry | grep '^Belfry web Workspace: '
  v belfry web | grep '^Belfry web Workspace: '
  test "$(grep -c "^$(v endpoint)/traces$" ".verification/$RUN/opened-urls.log")" = 2
  ```

- **Foreground.** Stop the Daemon and run `serve` in the background of the shell. Status becomes healthy while `serve` keeps running, and stopping the Daemon ends it.

  ```sh
  v belfry daemon stop
  v belfry daemon serve &
  for _ in $(seq 30); do v belfry daemon status >/dev/null 2>&1 && break; sleep 0.2; done
  v belfry daemon status
  v belfry daemon stop
  wait
  ```

- **Proof.** Start the Daemon again and load the URL it printed. The page is titled by its `Belfry trace workspace` link and lists traces.

  ```sh
  v belfry daemon start
  v browser steps <<'STEPS'
  goto /traces
  expect --role link --name "Belfry trace workspace"
  expect --role table --name "Trace results"
  capture run-daemon/workspace
  STEPS
  ```

## Gotchas

- `opened-urls.log` proves that Belfry asked for the right URL. Whether a real desktop then shows a browser window is not covered.
- `serve` exits with code `130` when `belfry daemon stop` ends it. That is not a failure.
- `status` writes the stopped message to stderr, and with `--json` it prints JSON and still exits `1`.
- The port stays the same across restarts because the run fixes it. The PID changes.
- Leave the Daemon running before you move on to another recipe. Doctor reports a stopped Daemon as a failure.
