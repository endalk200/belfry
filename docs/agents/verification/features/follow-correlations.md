# Follow trace and log correlations

A developer moves from a trace or span to the logs it produced, and from a log back to the exact span, without copying IDs. Logs that carry no trace ID say so by offering no link.

## Sub-features

- `correlate-trace-logs` lists a trace's logs under its waterfall.
- `correlate-inspect-log` opens a log beside the waterfall.
- `correlate-to-logs` opens a trace's or span's logs in the Logs view.
- `correlate-to-trace` opens the trace of a log with its span selected.
- `correlate-related` lists other results from the same trace.
- `correlate-none` shows uncorrelated logs without a trace link.

## How to get to it (user POV)

- Choose a log under `Trace logs` or in the inspector of a span.
- Choose `Open in Logs` under the waterfall.
- Choose `Span logs` in the inspector.
- Choose `View span in trace` on a log in the Logs view.
- Choose a log under `Same trace in these results`.
- Send a `GET` request to `/api/traces/<trace ID>/logs`.

## Driving it with verify.ts

Preconditions:

- A seeded run is healthy, and it was launched less than 15 minutes ago.
- `v fixture` has not been run again in it, so the fixture trace has exactly one log.

- **Log beside the waterfall.** Open the fixture trace and choose its log. The inspector shows the complete body, the waterfall stays, and `Escape` returns to the span.

  ```sh
  v browser steps <<'STEPS'
  goto /traces/11111111111111111111111111111111?span=3333333333333333
  click --in "region=Trace-correlated logs" --role button --name "inventory reservation declined"
  expect --role heading --name "Log record"
  expect --role complementary --name Inspector --contains "Complete body"
  expect --role button --name "Inspect span reserve inventory"
  capture follow-correlations/log-in-trace
  press Escape
  expect --role heading --name "Span details"
  click --in "region=Selected-span-correlated logs" --role button --name "inventory reservation declined"
  expect --role heading --name "Log record"
  press Escape
  STEPS
  ```

- **Span to logs.** Choose `Span logs`. The Logs view opens with trace and span chips and one result.

  ```sh
  v browser steps <<'STEPS'
  click --role button --name "Open correlated logs for selected span"
  expect --url "/logs\?.*filterSpan=3333333333333333.*correlation=span"
  expect --text "Span: 3333333333333333" --exact
  expect --role table --name "Log results" --attribute aria-rowcount=1
  capture follow-correlations/span-logs
  STEPS
  ```

- **Log to trace.** Choose the log, then `View span in trace`. The trace opens with the child span selected, and going back returns to the log.

  ```sh
  v browser steps <<'STEPS'
  click --in region=Results --role button --name "inventory reservation declined"
  click --role button --name "Open complete trace and focus span"
  expect --url "/traces/11111111111111111111111111111111\?.*span=3333333333333333"
  expect --role button --name "Inspect span reserve inventory" --attribute aria-pressed=true
  capture follow-correlations/log-to-trace
  back
  expect --role heading --name "Log record"
  STEPS
  ```

- **Trace to logs.** Open the trace and choose `Open in Logs`. The Logs view has the trace chip and no span chip.

  ```sh
  v browser steps <<'STEPS'
  goto /traces/11111111111111111111111111111111
  click --role button --name "Open correlated trace logs"
  expect --url "/logs\?.*correlation=trace"
  expect --text "Trace: 11111111111111111111111111111111" --exact
  expect --text "Span: 3333333333333333" --exact --hidden
  expect --role table --name "Log results" --attribute aria-rowcount=1
  STEPS
  ```

- **Related logs.** Find a demo trace with many logs, open one, and choose another under `Same trace in these results`. The record changes to that log.

  ```sh
  v browser steps <<'STEPS'
  goto /logs?q=rate+limited+after
  select --label "Time range" 360
  click --in region=Results --role button --name "rate limited after 50 recipients" --nth 0
  expect --role heading --name "Same trace in these results"
  click --in "region=Logs with the same trace ID" --role button --name "rate limited after 100 recipients"
  expect --role article --name "Log record" --contains "rate limited after 100 recipients"
  capture follow-correlations/related
  STEPS
  ```

- **Uncorrelated log.** Open a demo log that was written outside any trace. The record opens without a `View span in trace` button.

  ```sh
  v browser steps <<'STEPS'
  goto /logs?q=message+without+a+severity
  select --label "Time range" 360
  click --in region=Results --role button --name "message without a severity" --nth 0
  expect --role heading --name "Log record"
  expect --role button --name "Open complete trace" --hidden
  capture follow-correlations/uncorrelated
  STEPS
  ```

- **Query API.** Read the span's logs. The response holds the one fixture log.

  ```sh
  v api GET '/api/traces/11111111111111111111111111111111/logs?limit=100&spanId=3333333333333333' | grep 'inventory reservation declined'
  ```

## Gotchas

- Buttons have accessible names that differ from their visible text: `Open in Logs` is `Open correlated trace logs`, `Span logs (1)` is `Open correlated logs for selected span`, and `View span in trace` is `Open complete trace and focus span`.
- A log row in the Logs view is named by its body only. Under a trace, the name also holds the time, the severity, and the Service.
- Opening correlated logs replaces the earlier search and Service filters. Going back restores them.
- The filter chip repeats the search text, so an unscoped `--name` can choose the chip's `Remove filter` button and clear the search. Scope rows with `--in region=Results`.
