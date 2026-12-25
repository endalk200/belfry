# Browser Workspace UX

## Shared Workspace behavior

The browser renderer consumes `@belfry/workspace`. Shared state owns the active
signal, Service Filter, bounded trace/log queries, selection, refresh pause,
collapsed spans, correlation, and waterfall structure.

A Workspace Session keeps that state live. It queries when filters or selections
change, refreshes on the configured interval, cancels requests that a newer one
replaces, and keeps the address current. React renders the session's snapshot
and sends it actions. The browser owns navigation history: a developer's
actions add an entry, and changes the session makes itself, such as advancing a
live range or choosing the default span, replace the current one.

The default range is the configured `interfaces.default_range_minutes` (15
minutes out of the box), and refresh uses
`interfaces.refresh_interval_ms` (two seconds out of the box). Trace results
default to 100; log results default to 200. Selection remains stable across
refresh when the record still exists and moves predictably when it does not.

## Browser Workspace

The React/Vite interface provides:

- traces and logs as primary tabs;
- multi-Service filtering with namespace/name/environment identity;
- text, status, severity, duration, trace/span ID, and scalar-attribute filters;
- bounded trace waterfalls plus complete selected span and log detail;
- a collapsible, zoomable, virtualized waterfall for large traces;
- **Attributes**, **Events**, **Links**, and **Details** for the selected span,
  with expandable **Resource attributes** and **Scope attributes** under **Attributes**;
- trace-to-log, span-to-log, and log-to-trace navigation;
- pause, manual refresh, responsive layouts, and keyboard shortcuts;
- URL serialization for filters, range, sort, selection, and pause state.

On wide screens, the results, trace waterfall, and inspector sit side by side.
Opening a correlated log replaces the span in the inspector and keeps the
waterfall in view. Narrow screens use **Trace** and **Span details** controls
to switch between panels. The browser remembers the theme and result pane width.

Only visible waterfall/list windows plus overscan are rendered. Trace detail is
also capped by the configured query-result ceiling (at most 500 spans) and shows
an explicit truncation warning rather than creating an unbounded response.

## Data and error states

Loading, empty, stale/reconnecting, invalid-filter, and unavailable-store states
are explicit. Health distinguishes liveness, migration readiness, writer
readiness, and read availability. Structural trace defects are warnings in the
waterfall, not reasons to hide telemetry.

The web workflows are covered in Playwright at desktop and narrow viewport
sizes.
