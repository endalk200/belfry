---
name: belfry-debug
description: Use when checking that a change works in a locally running application, finding why an operation failed or was slow, or reading an application's traces and logs from Belfry.
compatibility: Requires the belfry CLI 0.2.0 or later.
---

# Debug with Belfry

Belfry stores the traces and logs that local applications send it. Read them as **evidence**: run the operation, then see what the application recorded while doing it.

`belfry errors --help` must work before you start. If the command is unknown, ask the developer to install the current CLI with `bun add --global @belfry/cli`. Every command documents its flags under `--help`.

## 1. Reproduce the operation

Run the operation yourself, even when the report is about something that already happened. Belfry only holds what ran on this machine, so a fresh run is usually the only evidence there is.

1. Start the application the way the project documents, unless it is already running your current code.
2. Note the time: `date -u +%Y-%m-%dT%H:%M:%SZ`. This is `<start>` in every command below, and it keeps evidence from earlier runs out.
3. Run the operation with the inputs from the report.

Done when the operation has run after `<start>`.

## 2. Confirm that its evidence arrived

```sh
belfry traces --service <name> --since <start> --wait 15s
```

`belfry services` lists the names. Applications send telemetry in batches, so `--wait` allows for the delay. Exit code 3 means nothing arrived: that is **missing evidence**, whatever the application itself returned. Go to [Missing evidence](#missing-evidence).

Done when a trace of your own operation is listed.

## 3. Read the evidence

```sh
belfry errors --service <name> --since <start>
belfry logs --service <name> --severity warn --since <start>
belfry trace <trace-id>
```

Read all three, even when the first is empty. Applications often handle a failure and answer normally, which leaves only a warning in the logs. `belfry trace` shows the failing spans with their exceptions, the span tree, and the logs written during the trace. Follow a failure down to the deepest failing span: the ones above it usually only pass it on.

For a slow operation, start from `belfry traces --sort slowest`. In the span tree, the slow span is the deepest one that accounts for the time. Compare its duration with the total of its children, and open it with `belfry span` for the attributes that say which input was slow.

Done when you can name the span or log that shows the cause, or have read all three and found nothing wrong.

## 4. Report or fix

Say what the evidence shows and where: the Service, the operation, the trace ID, and the browser link that Belfry printed. Label anything the telemetry does not show, such as a cause you inferred from the code, as an inference.

After a fix, repeat from step 1 with a new `<start>`. The fix is confirmed when the same operation arrives again and steps 2 and 3 show no failure.

## Missing evidence

```sh
belfry doctor --service <name> --since <start>
```

First make sure that you ran the operation after `<start>`. Then `doctor` checks each step between the application and Belfry, and says what to do about the first broken one. Also check how the application is configured to export: its endpoint, protocol, and whether it flushes before it exits. To repair or add that connection, use the `belfry-setup` skill.

Report the broken step to the developer with the exact setting, its file, and its current value, even when you worked around it for one run. Until evidence arrives, the operation is unverified.

## What the output means

- **`…`**, "more available", or "not shown": the output was cut. It names the command that shows the rest.
- **Still running**: a span has not ended. The operation is in progress, or the process stopped before finishing it.
- **`missing-parent`, `orphan-span`, `multiple-roots`**: part of the trace was not received. Another Service may not export, or may not pass on the trace context.
- **A log without a trace** is related to an operation only by its time and text, so call that link an inference.
- **Two Services with the same name**: probably two checkouts of one project. Select yours in full, as `namespace/name@environment`.
