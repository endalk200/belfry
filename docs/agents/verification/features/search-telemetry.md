# Search and filter telemetry

A developer narrows the traces or logs in the Workspace by text, Service, status, severity, attribute, and time, sees each active filter as a removable chip, and can share or reload the URL to get the same view back.

## Sub-features

- `search-text` matches traces and logs by text and shows a clear empty state for no match.
- `search-shortcut` focuses the search box from the keyboard.
- `search-service` limits results to selected Services.
- `search-advanced` combines status, duration, ID, and attribute filters.
- `search-errors` toggles error traces and high-severity logs in one click.
- `search-range-sort` changes the time range and the order.
- `search-clear` removes one filter or all of them.
- `search-url` restores the same filters from the URL.
- `search-api` returns the same matches from the Query API.

## How to get to it (user POV)

- Type in the search box, or press `/` first.
- Open the `Services` or `Filters` menu.
- Choose the error count above trace results, or `Level ≥ 17` above log results.
- Change the `Time range` or `Sort order` menu, or choose the `Time` or `Duration` column header.
- Choose `Filter` next to an attribute in the inspector.
- Open or reload a Workspace URL that contains filters.
- Send a `POST` request to `/api/traces/search` or `/api/logs/search`.

## Driving it with verify.ts

Preconditions:

- A seeded run is healthy, and it was launched less than 15 minutes ago.

- **Keyboard and text match.** Press `/`, type part of a span name, and apply. Only the fixture trace remains, although the matching span is not its root.

  ```sh
  v browser steps <<'STEPS'
  goto /traces
  expect --role table --name "Trace results"
  press /
  expect --css "#telemetry-search:focus"
  fill --role textbox --name "Search traces" "reserve inventory"
  click --role button --name "Apply trace search"
  expect --url "[?&]q=reserve"
  expect --role table --name "Trace results" --attribute aria-rowcount=1
  expect --in region=Results --role button --name "Open trace POST /checkout"
  capture search-telemetry/text-match
  STEPS
  ```

- **No match and clear.** Search for an absent word, then clear. The heading `No traces in this time range` appears, and `Clear filters` brings the results back.

  ```sh
  v browser steps <<'STEPS'
  fill --role textbox --name "Search traces" volcano
  press Enter
  expect --role heading --name "No traces in this time range"
  capture search-telemetry/no-match
  click --role button --name "Clear filters"
  expect --role region --name "Active filters" --hidden
  expect --role table --name "Trace results"
  STEPS
  ```

- **Service and advanced filters.** Pick a Service, then combine a status and an attribute. A chip appears for each filter, and only the fixture trace remains.

  ```sh
  v browser steps <<'STEPS'
  click --css "summary[aria-label^='Filter Services']"
  check --label "belfry-acceptance/inventory"
  expect --role table --name "Trace results" --attribute aria-rowcount=1
  press Escape
  click --css "summary[aria-label^='More filters']"
  select --label Status error
  fill --label "Attribute key" inventory.sku
  fill --label "Attribute value" BELFRY-42
  click --role button --name "Apply filters"
  expect --text "Service: belfry-acceptance/inventory · test" --exact
  expect --text "Status: error" --exact
  expect --text "Attribute: inventory.sku = BELFRY-42" --exact
  expect --role table --name "Trace results" --attribute aria-rowcount=1
  capture search-telemetry/combined
  STEPS
  ```

- **URL restore and chip removal.** Reload. All three chips return. Remove one, and only that filter goes away.

  ```sh
  v browser steps <<'STEPS'
  reload
  expect --text "Attribute: inventory.sku = BELFRY-42" --exact
  expect --text "Status: error" --exact
  click --role button --name "Remove filter Status: error"
  expect --text "Status: error" --exact --hidden
  expect --text "Attribute: inventory.sku = BELFRY-42" --exact
  click --role button --name "Clear all"
  expect --role region --name "Active filters" --hidden
  STEPS
  ```

- **Errors and sorting.** Toggle errors, sort by the `Duration` header, and then by the `Sort order` menu. The URL and the column's sort state follow, and every listed row reads `Error`.

  ```sh
  v browser steps <<'STEPS'
  click --css "[title='Toggle errors only']"
  expect --url "status=error"
  expect --css ".results-table .badge:not(.error)" --count 0
  click --role button --name Duration
  expect --url "sort=slowest"
  expect --role columnheader --name Duration --attribute aria-sort=descending
  capture search-telemetry/slowest-errors
  select --label "Sort order" oldest
  expect --role columnheader --name Time --attribute aria-sort=ascending
  click --role button --name "Time ↑"
  expect --url "sort=newest"
  STEPS
  ```

- **Duration and IDs.** Filter by the fixture's trace ID and a minimum duration, then by a maximum duration that is too short for it. The trace is listed first and gone after. In logs, its span ID leaves one record.

  ```sh
  v browser steps <<'STEPS'
  goto /traces
  click --css "summary[aria-label^='More filters']"
  fill --label "Trace ID" 11111111111111111111111111111111
  fill --label "Minimum duration (ms)" 0.001
  click --role button --name "Apply filters"
  expect --text "Duration ≥ 0.001 ms" --exact
  expect --role table --name "Trace results" --attribute aria-rowcount=1
  expect --in region=Results --role button --name "Open trace POST /checkout"
  click --css "summary[aria-label^='More filters']"
  fill --label "Minimum duration (ms)" ""
  fill --label "Maximum duration (ms)" 0.001
  click --role button --name "Apply filters"
  expect --text "Duration ≤ 0.001 ms" --exact
  expect --role heading --name "No traces in this time range"
  goto /logs
  click --css "summary[aria-label^='More filters']"
  fill --label "Span ID" 3333333333333333
  click --role button --name "Apply filters"
  expect --role table --name "Log results" --attribute aria-rowcount=1
  expect --in region=Results --role button --name "inventory reservation declined"
  capture search-telemetry/span-id
  STEPS
  ```

- **Promote an attribute.** Choose `Filter` next to an attribute of the fixture trace, and then of its log. Each time the chip appears in the toolbar.

  ```sh
  v browser steps <<'STEPS'
  goto /traces/11111111111111111111111111111111
  click --role button --name "Filter traces by http.route equals /checkout"
  expect --text "Attribute: http.route = /checkout" --exact
  goto /logs?q=reservation+declined
  click --in region=Results --role button --name "inventory reservation declined"
  click --role button --name "Filter logs by inventory.sku equals BELFRY-42"
  expect --text "Attribute: inventory.sku = BELFRY-42" --exact
  expect --role table --name "Log results" --attribute aria-rowcount=1
  STEPS
  ```

- **Logs.** Switch to logs, widen the range, keep severity 17 and above, and search. Only the fixture log remains.

  ```sh
  v browser steps <<'STEPS'
  goto /traces
  click --role button --name Logs --exact
  select --label "Time range" 60
  click --role button --name "Filter by severity number ≥ 17"
  expect --text "Severity ≥ 17" --exact
  fill --role textbox --name "Search logs" "reservation declined"
  press Enter
  expect --role table --name "Log results" --attribute aria-rowcount=1
  expect --in region=Results --role button --name "inventory reservation declined"
  expect --role combobox --name "Time range" --value 60
  capture search-telemetry/logs
  STEPS
  ```

- **Query API.** Send the same trace and log searches. Each returns the one fixture record.

  ```sh
  v api POST /api/traces/search '{"fromNs":"{from}","toNs":"{to}","services":[],"status":"error","text":"reserve inventory","attributes":[],"sort":"newest","limit":100}' | grep '"traceId":"11111111111111111111111111111111"'
  v api POST /api/logs/search '{"fromNs":"{from}","toNs":"{to}","services":[],"minimumSeverity":17,"text":"reservation declined","attributes":[],"sort":"newest","limit":100}' | grep '"spanId":"3333333333333333"'
  ```

## Gotchas

- `--label "Search traces"` matches the form and its text box. Use `--role textbox`.
- Trace text search matches a phrase in span names, status messages, event names, the types and messages of `exception` events, and indexed attributes. It does not cover the stack traces of those events. Log text search covers the whole body, so it can match a stack trace that was logged. Trace and span IDs have their own fields under `Filters`.
- Attribute keys that look like identifiers or secrets, such as `order.id`, are not indexed, so filtering by them finds nothing. Fixture and `http.*` attributes work.
- Results are capped at 100 traces and 200 logs. `aria-rowcount` is the loaded count, and a `+` after the number above the list marks more.
- After 15 minutes the fixture leaves the default range. Select `Time range` `60` or `360`, or launch a new run.
- Only the visible rows exist in the page. Search instead of looking for a row further down.
