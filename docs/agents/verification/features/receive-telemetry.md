# Receive telemetry

An instrumented Service exports traces and logs to Belfry over OTLP/HTTP, and they appear in an open Workspace without a reload. Malformed or remote requests are refused, and the reason is available under ingestion diagnostics.

## Sub-features

- `receive-empty` shows how to connect a first Service while the Store holds no telemetry.
- `receive-sdk` accepts traces and logs from an OpenTelemetry SDK.
- `receive-json` accepts OTLP JSON.
- `receive-protobuf` accepts gzip-compressed OTLP protobuf.
- `receive-live` shows new telemetry in an open Workspace.
- `receive-reject` refuses malformed payloads and requests from remote websites.
- `receive-diagnostics` explains rejected requests.

## How to get to it (user POV)

- Point an OpenTelemetry SDK's OTLP/HTTP exporter at the Daemon.
- Send a `POST` request to `/v1/traces` or `/v1/logs`.
- Choose `Ingestion diagnostics` under an empty trace or log search, once the Store holds some telemetry.

## Driving it with verify.ts

Preconditions:

- The run was launched with `v launch --empty`.
- Nothing has been exported to it yet.

- **Empty state.** Open the Workspace. The heading `Waiting for your first Service` appears with the `OTEL_*` settings for this run's endpoint, and the accepted counters are zero.

  ```sh
  v browser steps <<STEPS
  goto /traces
  expect --role heading --name "Waiting for your first Service"
  expect --role region --name Results --contains "OTEL_EXPORTER_OTLP_ENDPOINT=$(v endpoint)"
  capture receive-telemetry/empty
  STEPS
  v api GET /api/ingestion/stats | grep '"acceptedTraceRecords":"0","acceptedLogRecords":"0"'
  ```

- **SDK export, seen live.** Export the fixture while the page stays open. The trace appears without a reload, and the counters rise by 2 spans and 1 log.

  ```sh
  v fixture
  v browser steps <<'STEPS'
  expect --in region=Results --role button --name "Open trace POST /checkout"
  capture receive-telemetry/live
  STEPS
  v api GET /api/ingestion/stats | grep '"acceptedTraceRecords":"2","acceptedLogRecords":"1"'
  ```

- **JSON export.** Post one span and one log as JSON. Both return `HTTP 200`, and both appear in the Workspace.

  ```sh
  v api POST /v1/traces '{"resourceSpans":[{"resource":{"attributes":[{"key":"service.name","value":{"stringValue":"json-service"}}]},"scopeSpans":[{"spans":[{"traceId":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","spanId":"aaaaaaaaaaaaaaaa","name":"json export","kind":1,"startTimeUnixNano":"{to}","endTimeUnixNano":"{to}"}]}]}]}'
  v api POST /v1/logs '{"resourceLogs":[{"resource":{"attributes":[{"key":"service.name","value":{"stringValue":"json-service"}}]},"scopeLogs":[{"logRecords":[{"timeUnixNano":"{to}","severityNumber":9,"severityText":"INFO","body":{"stringValue":"json log export"}}]}]}]}'
  v browser steps <<'STEPS'
  expect --in region=Results --role button --name "Open trace json export"
  click --role button --name Logs --exact
  expect --in region=Results --role button --name "json log export"
  capture receive-telemetry/json
  STEPS
  ```

- **Protobuf export.** Post a gzip-compressed protobuf span. The response is `200`, and the stored trace has the exported name.

  ```sh
  BELFRY_URL="$(v endpoint)" bun -e '
    const { opentelemetry } = await import("./packages/otlp-proto/generated/otlp.js");
    const time = String(BigInt(Date.now()) * 1000000n);
    const span = { traceId: Buffer.from("b".repeat(32), "hex"), spanId: Buffer.from("b".repeat(16), "hex"), name: "protobuf export", kind: 1, startTimeUnixNano: time, endTimeUnixNano: time };
    const Request = opentelemetry.proto.collector.trace.v1.ExportTraceServiceRequest;
    const bytes = Request.encode(Request.fromObject({ resourceSpans: [{ scopeSpans: [{ spans: [span] }] }] })).finish();
    const headers = { "content-type": "application/x-protobuf", "content-encoding": "gzip" };
    const response = await fetch(process.env.BELFRY_URL + "/v1/traces", { method: "POST", headers, body: Bun.gzipSync(bytes) });
    console.log(response.status);
    process.exit(response.ok ? 0 : 1);
  '
  v api GET /api/traces/bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb | grep -o '"rootOperation":"protobuf export"'
  ```

- **Malformed payload.** Post broken JSON. The response is `HTTP 400` with a decoding message.

  ```sh
  output=$(v api POST /v1/traces '{"resourceSpans":' 2>&1 || true)
  printf '%s\n' "$output" | grep '^HTTP 400$'
  printf '%s\n' "$output" | grep 'Could not decode OTLP trace export request'
  ```

- **Remote website.** Send a request with a remote origin. The response is `403`.

  ```sh
  test "$(curl -s -o /dev/null -w '%{http_code}' -H 'Origin: https://example.com' -H 'content-type: application/json' -d '{}' "$(v endpoint)/v1/traces")" = 403
  ```

- **Diagnostics.** Search for something absent and follow the link in the empty state. The page lists the malformed request with the code `malformed_payload`.

  ```sh
  v browser steps <<'STEPS'
  goto /traces?q=volcano
  click --role link --name "Ingestion diagnostics"
  expect --css body --contains malformed_payload
  capture receive-telemetry/diagnostics
  STEPS
  ```

## Gotchas

- `Waiting for your first Service` appears only while the Store is empty. Once anything is stored, an empty search reads `No traces in this time range` or `No logs in this time range` and links to `Ingestion diagnostics`. An empty list of a trace's or span's logs reads `No logs reference this trace` or `No logs reference this span`, without that link.
- Sending the fixture twice replaces the trace but stores the log a second time. Launch a new run when a recipe counts logs.
- Counters count spans and logs, not requests or traces.
- A refused remote origin is not listed in diagnostics. Only payload and storage failures are.
- `v fixture` uses the SDK's JSON exporter. It does not cover protobuf.
- The Workspace shows the last 15 minutes by default, so telemetry with an old timestamp is stored but not visible.
