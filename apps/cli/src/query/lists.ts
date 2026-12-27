import type { ErrorGroup, ServiceSummary } from "@belfry/query-api";
import type { LogSummary, TraceSummary } from "@belfry/telemetry";
import { formatNanoseconds } from "@belfry/workspace";

import { count, type Emphasis, escapeControls, oneLine, serviceName, severityLabel } from "./text.js";
import { formatInstant } from "./time.js";

export const renderServices = (services: ReadonlyArray<ServiceSummary>, emphasis: Emphasis): ReadonlyArray<string> =>
	services.flatMap(({ errorCount, lastSeenNs, logCount, service, spanCount, unknownService }) => [
		escapeControls(serviceName(service)),
		`  ${count(spanCount, "span")}${errorCount === 0 ? "" : ` (${emphasis.failure(`${errorCount} failed`)})`}, ${count(logCount, "log")} · last ${formatInstant(lastSeenNs)}`,
		...(unknownService ? ["  Sent without a service.name. Set OTEL_SERVICE_NAME to identify it."] : []),
	]);

export const renderErrorGroups = (groups: ReadonlyArray<ErrorGroup>, emphasis: Emphasis): ReadonlyArray<string> =>
	groups.flatMap((group) => {
		const { latest } = group;
		const sources = [
			...(group.spanCount === 0 ? [] : [count(group.spanCount, "span")]),
			...(group.logCount === 0 ? [] : [count(group.logCount, "log")]),
		];
		const seen =
			group.firstSeenNs === group.lastSeenNs
				? formatInstant(group.lastSeenNs)
				: `first ${formatInstant(group.firstSeenNs)}, last ${formatInstant(group.lastSeenNs)}`;
		return [
			`${emphasis.failure("ERROR")} ${escapeControls(serviceName(group.service))} · ${group.exceptionType === undefined ? "" : `${oneLine(group.exceptionType)}: `}${oneLine(group.message, 400)}`,
			`  ${sources.join(" and ")}${group.traceCount === 0 ? "" : ` in ${count(group.traceCount, "trace")}`} · ${seen}`,
			// A log can name a trace that never arrived, so its own command is always given too.
			`  latest: ${[
				...(latest.traceId === undefined ? [] : [`belfry trace ${latest.traceId}`]),
				...(latest.logId !== undefined
					? [`belfry log ${latest.logId}`]
					: latest.traceId === undefined || latest.spanId === undefined
						? []
						: [`belfry span ${latest.traceId} ${latest.spanId}`]),
			].join(" · ")}`,
		];
	});

export const renderTraces = (traces: ReadonlyArray<TraceSummary>, emphasis: Emphasis): ReadonlyArray<string> =>
	traces.flatMap((trace) => [
		`${traceStatus(trace, emphasis)} ${oneLine(trace.rootOperation)} · ${trace.active ? "still running" : formatNanoseconds(trace.durationNs)} · ${formatInstant(trace.startTimeNs)}`,
		`  trace ${trace.traceId} · ${count(trace.spanCount, "span")}${trace.errorCount === 0 ? "" : `, ${trace.errorCount} failed`} · ${trace.services.map((service) => escapeControls(serviceName(service))).join(", ")}${trace.warnings.length === 0 ? "" : ` · ${trace.warnings.join(", ")}`}`,
	]);

export const traceStatus = (trace: Pick<TraceSummary, "active" | "errorCount">, emphasis: Emphasis): string =>
	trace.errorCount > 0 ? emphasis.failure("ERROR") : trace.active ? "RUNNING" : "OK";

export const renderLogs = (logs: ReadonlyArray<LogSummary>, emphasis: Emphasis): ReadonlyArray<string> => [
	...logs.flatMap((log) => [
		`${formatInstant(logTimeNs(log))} ${severity(log, emphasis)} ${escapeControls(serviceName(log.service))} · ${logPreview(log)}`,
		`  log ${log.id}${log.traceId === undefined ? "" : ` · trace ${log.traceId}`}${log.spanId === undefined ? "" : ` · span ${log.spanId}`}`,
	]),
	...(logs.some((log) => logPreview(log).endsWith("…"))
		? ["", "… marks shortened text. For the whole log, run: belfry log <log-id>"]
		: []),
];

export const logTimeNs = (log: Pick<LogSummary, "observedTimeNs" | "timestampNs">): bigint =>
	log.timestampNs ?? log.observedTimeNs ?? 0n;

export const logPreview = (log: Pick<LogSummary, "bodyPreview" | "truncated">): string => {
	const preview = oneLine(log.bodyPreview);
	return preview === "" ? "(empty body)" : log.truncated && !preview.endsWith("…") ? `${preview}…` : preview;
};

export const severity = (log: Pick<LogSummary, "severityNumber" | "severityText">, { failure }: Emphasis): string => {
	const label = severityLabel(log.severityNumber, log.severityText);
	return (log.severityNumber ?? 0) >= 17 ? failure(label) : label;
};
