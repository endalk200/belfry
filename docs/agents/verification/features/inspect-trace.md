# Inspect a trace

A developer opens a trace and sees its spans from every participating Service as a waterfall, with the selected span's attributes, events, links, and details beside it. Broken, unfinished, and very large traces still open, with their problems stated.

## Sub-features

- `trace-open` opens a trace from the results or its URL.
- `trace-waterfall` collapses, zooms, and highlights spans by Service.
- `trace-inspector` shows attributes, events, links, and details of the selected span.
- `trace-warnings` names structural problems such as a missing parent.
- `trace-large` renders part of a large trace and says what is missing.
- `trace-active` shows spans that never finished as running.
- `trace-narrow` switches between the waterfall and the inspector on narrow screens.
- `trace-close` returns to the results.

## How to get to it (user POV)

- Choose a trace in the results.
- Open `/traces/<trace ID>`, for example from a copied link.
- Choose `View span in trace` on a log. [Follow trace and log correlations](./follow-correlations.md) covers this entry point.

## Driving it with verify.ts

Preconditions:

- A seeded run is healthy, and it was launched less than 15 minutes ago.

- **Open from results.** Choose the fixture trace. The detail shows its name, status, and counts, and the root span is selected.

  ```sh
  v browser steps <<'STEPS'
  goto /traces?q=reserve+inventory
  click --in region=Results --role button --name "Open trace POST /checkout"
  expect --url "/traces/11111111111111111111111111111111"
  expect --role article --name "Trace detail" --contains "2 services"
  expect --role article --name "Trace detail" --contains "2 errors"
  expect --role button --name "Inspect span POST /checkout" --attribute aria-pressed=true
  capture inspect-trace/opened
  STEPS
  ```

- **Waterfall.** Collapse and expand the root, zoom in and reset, and highlight a Service. The child row hides and returns, the scale reads `2×` and then `1×`, and the Service button is pressed.

  ```sh
  v browser steps <<'STEPS'
  click --role button --name "Collapse POST /checkout"
  expect --role button --name "Inspect span reserve inventory" --hidden
  click --role button --name "Expand POST /checkout"
  expect --role button --name "Inspect span reserve inventory"
  click --role button --name "Zoom in"
  expect --css "[title='Reset scale']" --contains "2×"
  click --css "[title='Reset scale']"
  expect --css "[title='Reset scale']" --contains "1×"
  click --role button --name "Highlight belfry-acceptance/inventory · test"
  expect --role button --name "Highlight belfry-acceptance/inventory · test" --attribute aria-pressed=true
  STEPS
  ```

- **Inspector.** Choose the child span and go through each section. The inspector shows its error message, attribute, event, link target, and parent ID.

  ```sh
  v browser steps <<'STEPS'
  click --role button --name "Inspect span reserve inventory"
  expect --url "span=3333333333333333"
  expect --role complementary --name Inspector --contains "inventory unavailable"
  expect --role complementary --name Inspector --contains "BELFRY-42"
  capture inspect-trace/attributes
  click --role button --name "Events (1)"
  expect --role complementary --name Inspector --contains "inventory.declined"
  click --role button --name "Links (1)"
  expect --role complementary --name Inspector --contains "44444444444444444444444444444444"
  click --in complementary=Inspector --role button --name Details --exact
  expect --role complementary --name Inspector --contains "2222222222222222"
  capture inspect-trace/details
  STEPS
  ```

- **Close and deep link.** Press `Escape`, then open the span's URL directly. The detail closes, and the link brings back the trace with the child span selected.

  ```sh
  v browser steps <<'STEPS'
  press Escape
  expect --role article --name "Trace detail" --hidden
  goto /traces/11111111111111111111111111111111?span=3333333333333333
  expect --role button --name "Inspect span reserve inventory" --attribute aria-pressed=true
  click --role button --name "Close trace detail"
  expect --role article --name "Trace detail" --hidden
  STEPS
  ```

- **Broken trace.** Open a demo trace whose parent span never arrived. It lists `missing-parent` and still draws the waterfall.

  ```sh
  v browser steps <<'STEPS'
  goto /traces?q=parent+never+exported
  select --label "Time range" 360
  click --in region=Results --role button --name "Open trace POST /refunds (parent never exported)" --nth 0
  expect --role article --name "Trace detail" --contains "missing-parent"
  expect --role button --name "Inspect span INSERT refunds"
  capture inspect-trace/missing-parent
  STEPS
  ```

- **Large trace.** Open the 651-span demo trace. It says that it shows 500 of 651 spans, and only the visible rows are in the page.

  ```sh
  v browser steps <<'STEPS'
  goto /traces?q=reindex+catalog
  select --label "Time range" 360
  click --in region=Results --role button --name "Open trace reindex catalog (650 spans)" --nth 0
  expect --role article --name "Trace detail" --contains "Showing 500 of 651 spans. The waterfall is incomplete."
  capture inspect-trace/large
  STEPS
  ```

- **Unfinished trace.** Open the demo trace that never ends. Its badge and duration read `Running` and `running`.

  ```sh
  v browser steps <<'STEPS'
  goto /traces?q=still+running
  select --label "Time range" 360
  click --in region=Results --role button --name "Open trace process orders.refunded (still running)" --nth 0
  expect --role article --name "Trace detail" --contains "Running"
  expect --role complementary --name Inspector --contains "running-span"
  capture inspect-trace/active
  STEPS
  ```

- **Narrow screen.** Shrink to a phone width and choose a span. The inspector replaces the waterfall, and `Trace` brings the waterfall back.

  ```sh
  v browser steps <<'STEPS'
  resize 390 844
  goto /traces/11111111111111111111111111111111
  click --role button --name "Inspect span reserve inventory"
  expect --role button --name "Span details" --attribute aria-pressed=true
  expect --text "inventory unavailable"
  expect --role button --name "Inspect span reserve inventory" --hidden
  capture inspect-trace/narrow-inspector
  click --role button --name Trace --exact
  expect --role button --name "Inspect span reserve inventory"
  capture inspect-trace/narrow-waterfall
  resize 1440 1000
  STEPS
  ```

## Gotchas

- The viewport size persists across commands. Go back to 1440 by 1000 after the narrow recipe, also when it fails halfway.
- The trace detail has two `Close trace detail` buttons, and the screen width decides which one is visible. Hidden elements have no role, so `--role` finds the right one.
- A trace keeps its inspector section when you choose another span. Choose the section you need before asserting on its content.
- A search for a demo trace can return several of them, since the seeder repeats its awkward cases. Use `--nth 0`.
- The waterfall draws only visible rows, so a span further down has no `Inspect span` button until you scroll or open its URL.
