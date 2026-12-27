---
name: belfry-setup
description: Use when connecting a project to Belfry, adding OpenTelemetry to a project for local debugging, or repairing an application whose telemetry does not reach Belfry.
compatibility: Requires the belfry CLI 0.2.0 or later.
---

# Connect a project to Belfry

Belfry receives OpenTelemetry traces and logs from applications on this machine. The project decides how it is instrumented. This skill covers the **connection**: what Belfry needs to receive, and how to prove that it does.

`belfry doctor --help` must work before you start. If the command is unknown, ask the developer to install the current CLI with `bun add --global @belfry/cli`. Every command documents its flags under `--help`.

## 1. Survey the project

Find out:

- its language, framework, and logger, and the command that runs it locally;
- whether it already has OpenTelemetry, and where it exports to now;
- where local settings live, such as `.env`, a compose file, or a run script, and which settings production uses;
- which file instructs coding agents, such as `AGENTS.md` or `CLAUDE.md`.

Done when you can answer each point from the project's files.

## 2. Agree on the approach

Changing dependencies or an existing export is the developer's decision. End your turn with the one question that applies, before you edit anything. Your last message holds the whole proposal, so that the developer can answer from it alone:

- **No OpenTelemetry:** propose the approach that best fits this project's language, framework, and conventions. Name each package you would add and each file you would change.
- **Already exports elsewhere:** ask whether local runs should send to Belfry instead, or to both.
- **OpenTelemetry without a local destination:** nothing to ask. Continue.

Done when the developer has answered, or there was nothing to ask.

## 3. Make the connection

`belfry daemon start --json` starts Belfry and prints its `endpoint`, normally `http://127.0.0.1:4318`.

| Belfry needs | Details |
| --- | --- |
| OTLP over HTTP | Protobuf or JSON, to `<endpoint>/v1/traces` and `<endpoint>/v1/logs`. Many SDKs default to gRPC, so set the protocol explicitly. |
| Traces and logs only | Belfry does not receive metrics. Turn the metrics exporter off for local runs, or it reports errors. |
| A clear identity | `service.name` names the component. `service.namespace` groups the project's Services. `deployment.environment.name` is `development`. |
| Logs inside their span | Send the logger the project already uses through OpenTelemetry, so that each log carries the ID of the span it was written in. |
| Failures marked as failures | A failed operation records its exception and sets its span's status to error. |
| Everything, promptly | Sample every trace locally. A script, test, or command flushes before it exits. |

SDKs that follow the standard read all of this from the environment:

```sh
OTEL_SERVICE_NAME=<component>
OTEL_RESOURCE_ATTRIBUTES=service.namespace=<project>,deployment.environment.name=development
OTEL_EXPORTER_OTLP_ENDPOINT=<endpoint>
OTEL_EXPORTER_OTLP_PROTOCOL=http/protobuf
OTEL_TRACES_EXPORTER=otlp
OTEL_LOGS_EXPORTER=otlp
OTEL_METRICS_EXPORTER=none
```

OpenTelemetry packages move and merge between releases. Install them from one release line, and follow the documentation and types of the versions you installed over what you remember.

Check which of these variables the project's SDK really reads, and configure the rest in code. Put the values in the local settings you found in step 1. Production settings stay exactly as they are, and the application still runs when Belfry is not there.

When several checkouts of the project run at once, give each its own `service.namespace`, such as `shop-fix-cart`, so their telemetry can be told apart.

Done when a normal local run uses these settings, and a diff shows no change to production settings.

## 4. Prove it

Run the application the way the developer does, and exercise one real operation, ideally one that also logs. Then:

```sh
belfry doctor --service <name> --since 5m
belfry traces --service <name> --since 5m --wait 15s
```

Work through every warning and failure that `doctor` reports for this Service. It names the broken step and what to do about it.

When a signal is still missing, find out which half of its path is broken before you change more code. Export that signal to the console for one run (`OTEL_TRACES_EXPORTER=console` or `OTEL_LOGS_EXPORTER=console`, or the SDK's console exporter in code) and repeat the operation:

- **Nothing is printed:** the application does not produce it. Usually the SDK starts after the modules it should instrument, the instrumentation does not support how this project loads modules, or the code uses another copy or version of the OpenTelemetry API than the SDK registered with. Check for that last one in the installed dependencies. When automatic instrumentation does not fit, start a span around the operation in the project's own code.
- **It is printed:** the export is broken. Check the endpoint, protocol, and flush, with the SDK's diagnostic output on (often `OTEL_LOG_LEVEL=debug`).

Repeat until all three signals below are there. A connection that sends only some of them is unfinished work, not a result to hand over.

Done when `doctor` shows traces, logs, and logs linked to traces for this Service, and `belfry trace <trace-id>` shows the operation you ran. A test message sent by hand does not count, because it proves nothing about the application.

## 5. Tell the next agent

Offer to add a note to the project's agent instructions, and add it if the developer agrees:

```markdown
Local runs send traces and logs to Belfry as `<namespace>/<name>`. After running or testing a change, check it with the `belfry-debug` skill.
```

Finish by reporting what you changed, the Service's full name, and the browser link to the trace from step 4.
