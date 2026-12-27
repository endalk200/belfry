import { stripVTControlCharacters } from "node:util";
import type { Page } from "@belfry/query-api";
import type {
	LogDetail,
	LogSummary,
	ResourceDetail,
	ScopeDetail,
	SpanDetail,
	TelemetryAttributes,
	TraceDetail,
	TraceSpanDetail,
} from "@belfry/telemetry";
import { formatNanoseconds } from "@belfry/workspace";

import { logPreview, logTimeNs, severity, traceStatus } from "./lists.js";
import {
	attributeLines,
	block,
	count,
	type Emphasis,
	escapeControls,
	oneLine,
	plainValue,
	serviceName,
	severityLabel,
	shellCommand,
} from "./text.js";
import { formatInstant } from "./time.js";

const maxFailingSpans = 10;
const maxFailingSpanAttributes = 12;
const maxStackLines = 6;
const maxTraceLogs = 20;
const maxVisibleDepth = 16;
const identityKeys = new Set([
	"service.name",
	"service.namespace",
	"deployment.environment.name",
	"deployment.environment",
]);

export type TraceLogs = {
	readonly first: Page<LogSummary>;
	/** Warnings and errors from the whole trace. */
	readonly important: Page<LogSummary>;
	/** Lists every log of the trace. */
	readonly command: string;
};

export const renderTrace = (
	trace: TraceDetail,
	logs: TraceLogs,
	maxRows: number,
	emphasis: Emphasis,
): ReadonlyArray<string> => {
	const failing = trace.spans.filter(({ status }) => status.code === 2);
	const lines = [
		`${traceStatus(trace, emphasis)} trace ${trace.traceId}`,
		`${oneLine(trace.rootOperation)} · ${trace.active ? "still running" : formatNanoseconds(trace.durationNs)} · started ${formatInstant(trace.startTimeNs)}`,
		`${count(trace.spanCount, "span")}, ${trace.errorCount} failed · ${trace.services.map((service) => escapeControls(serviceName(service))).join(", ")}`,
	];
	if (trace.active) lines.push("Some spans have not ended, so later spans and errors may still arrive.");
	if (trace.warnings.length > 0) lines.push(`Structure warnings: ${trace.warnings.join(", ")}`);

	const notLoaded = trace.errorCount - failing.length;
	if (notLoaded > 0) {
		lines.push(
			`${count(notLoaded, "failing span")} not shown: this trace has more spans than Belfry loads at once. To see what failed, run: ${shellCommand(["belfry", "errors", "--since", (trace.startTimeNs - 1n).toString()])}`,
		);
	}
	if (failing.length > 0) {
		lines.push("", "Failing spans:");
		for (const span of failing.slice(0, maxFailingSpans)) lines.push(...failingSpan(span, emphasis));
		if (failing.length > maxFailingSpans) {
			lines.push(`  ${failing.length - maxFailingSpans} more failing spans are marked ERROR below.`);
		}
	}
	lines.push(...spanTree(trace, maxRows, emphasis));
	lines.push(...traceLogs(trace, logs, emphasis));
	lines.push(...sharedContext(trace.spans));
	return lines;
};

const failingSpan = (span: TraceSpanDetail, emphasis: Emphasis): ReadonlyArray<string> => {
	const attributes = Object.entries(span.attributes);
	const open = `belfry span ${span.traceId} ${span.spanId}`;
	const lines = [
		`  ${emphasis.failure("ERROR")} ${oneLine(span.name)} · ${escapeControls(serviceName(span.service))} · span ${span.spanId}`,
	];
	const exceptions = span.events.filter(({ name }) => name === "exception");
	if (span.status.message !== undefined && span.status.message.trim() !== "") {
		lines.push(`    status: ${oneLine(span.status.message, 400)}`);
	}
	for (const { attributes: exception } of exceptions) {
		const text = ["exception.type", "exception.message"].flatMap((key) =>
			exception[key] === undefined ? [] : [oneLine(plainValue(exception[key]), 400)],
		);
		lines.push(`    exception: ${text.length === 0 ? "(no details recorded)" : text.join(": ")}`);
		const stack = exception["exception.stacktrace"];
		if (stack === undefined) continue;
		const stackLines = plainValue(stack)
			.split(/\r\n|\r|\n/u)
			.filter((line) => line.trim() !== "");
		lines.push(...stackLines.slice(0, maxStackLines).map((line) => `      ${oneLine(line)}`));
		if (stackLines.length > maxStackLines) {
			lines.push(`      … ${count(stackLines.length - maxStackLines, "more line")}: ${open}`);
		}
	}
	lines.push(
		...attributes
			.slice(0, maxFailingSpanAttributes)
			.map(([key, value]) => `    ${escapeControls(key)}: ${oneLine(plainValue(value))}`),
	);
	if (attributes.length > maxFailingSpanAttributes) {
		lines.push(`    … ${count(attributes.length - maxFailingSpanAttributes, "more attribute")}: ${open}`);
	}
	return lines;
};

const spanTree = (trace: TraceDetail, maxRows: number, emphasis: Emphasis): ReadonlyArray<string> => {
	const { spans } = trace;
	const visible = visibleSpans(spans, maxRows);
	const severalServices = trace.services.length > 1;
	const rows = spans
		.filter(({ spanId }) => visible.has(spanId))
		.map((span) => [
			offset(span.startTimeNs, trace.startTimeNs),
			span.endTimeNs === undefined ? "running" : formatNanoseconds(span.endTimeNs - span.startTimeNs),
			[
				`${"  ".repeat(Math.min(span.depth, maxVisibleDepth))}${span.depth > maxVisibleDepth ? `(depth ${span.depth}) ` : ""}${span.status.code === 2 ? `${emphasis.failure("ERROR")} ` : ""}${oneLine(span.name)}`,
				...(severalServices ? [escapeControls(serviceName(span.service))] : []),
				`span ${span.spanId}`,
				...(span.logCount === 0 ? [] : [count(span.logCount, "log")]),
				...(span.warnings.length === 0 ? [] : [span.warnings.join(", ")]),
			].join(" · "),
		]);
	const lines = ["", "Spans (start offset, duration):", ...columns(rows)];
	const hidden = spans.length - rows.length;
	if (hidden > 0) {
		lines.push(
			`  ${count(hidden, "span")} not shown. To see more, run: belfry trace ${trace.traceId} --limit ${spans.length}`,
		);
	}
	if (trace.spansTruncated) {
		lines.push(
			`  Belfry loads at most ${spans.length} of this trace's ${trace.spanCount} spans. Open others by ID with: belfry span ${trace.traceId} <span-id>`,
		);
	}
	return lines;
};

/** The first spans in tree order, making room for every failing span and the path that leads to it. */
const visibleSpans = (spans: ReadonlyArray<TraceSpanDetail>, maxRows: number): ReadonlySet<string> => {
	const parents = new Map(spans.map(({ parentSpanId, spanId }) => [spanId, parentSpanId]));
	const visible = new Set<string>();
	for (const span of spans) {
		if (span.status.code !== 2) continue;
		let current: string | undefined = span.spanId;
		while (current !== undefined && parents.has(current) && !visible.has(current)) {
			visible.add(current);
			current = parents.get(current);
		}
	}
	for (const { spanId } of spans) {
		if (visible.size >= maxRows) break;
		visible.add(spanId);
	}
	return visible;
};

const traceLogs = (
	trace: TraceDetail,
	{ command, first, important }: TraceLogs,
	emphasis: Emphasis,
): ReadonlyArray<string> => {
	const loaded = new Map([...important.items, ...first.items].map((log) => [log.id, log]));
	if (loaded.size === 0) return ["", "No logs reference this trace."];
	// Warnings and errors were loaded first, so they are what remains when there is not room for everything.
	const shown = [...loaded.values()].slice(0, maxTraceLogs);
	const complete = shown.length === loaded.size && !first.truncated && !important.truncated;
	const rows = shown
		.sort((left, right) => (logTimeNs(left) < logTimeNs(right) ? -1 : 1))
		.map((log) => [
			offset(logTimeNs(log), trace.startTimeNs),
			severity(log, emphasis),
			`${escapeControls(serviceName(log.service))} · ${logPreview(log)} · log ${log.id}`,
		]);
	const total = `${loaded.size}${first.truncated || important.truncated ? "+" : ""}`;
	return [
		"",
		complete
			? "Logs (offset from trace start):"
			: `Logs (offset from trace start), ${rows.length} of ${total}, choosing warnings and errors first. For all of them, run: ${command}`,
		...columns(rows),
	];
};

/** Resource and scope details repeat on every span, so each distinct one is listed once. */
const sharedContext = (spans: ReadonlyArray<SpanDetail>): ReadonlyArray<string> => {
	const contexts = new Map<string, { resources: Set<string>; scopes: Set<string> }>();
	for (const { resource, scope, service } of spans) {
		const name = escapeControls(serviceName(service));
		const context = contexts.get(name) ?? { resources: new Set(), scopes: new Set() };
		context.resources.add(inlineAttributes(resource.attributes));
		context.scopes.add(scopeName(scope));
		contexts.set(name, context);
	}
	return [
		"",
		"Services:",
		...[...contexts].flatMap(([name, { resources, scopes }]) => [
			`  ${name}`,
			...[...resources].filter((text) => text !== "").map((text) => `    resource: ${text}`),
			`    instrumentation: ${[...scopes].join(", ")}`,
		]),
	];
};

const inlineAttributes = (attributes: TelemetryAttributes): string =>
	Object.entries(attributes)
		.filter(([key]) => !identityKeys.has(key))
		.map(([key, value]) => `${escapeControls(key)}=${oneLine(plainValue(value), 120)}`)
		.join(" ");

const scopeName = ({ name, version }: ScopeDetail): string =>
	`${name === "" ? "(unnamed)" : oneLine(name)}${version === undefined || version === "" ? "" : ` ${oneLine(version)}`}`;

const spanKinds = ["unspecified", "internal", "server", "client", "producer", "consumer"] as const;

export const renderSpan = (span: TraceSpanDetail, emphasis: Emphasis): ReadonlyArray<string> => [
	`${span.status.code === 2 ? emphasis.failure("ERROR") : span.endTimeNs === undefined ? "RUNNING" : "OK"} span ${span.spanId}`,
	`${oneLine(span.name)} · ${escapeControls(serviceName(span.service))} · ${span.endTimeNs === undefined ? "still running" : formatNanoseconds(span.endTimeNs - span.startTimeNs)} · started ${formatInstant(span.startTimeNs)}`,
	`trace: ${span.traceId}`,
	`parent: ${span.parentSpanId ?? "none"}`,
	`kind: ${spanKinds[span.kind]}`,
	...(span.status.message === undefined ? [] : [`status message: ${block(span.status.message, "  ")}`]),
	...(span.traceState === undefined || span.traceState === "" ? [] : [`trace state: ${oneLine(span.traceState)}`]),
	...(span.warnings.length === 0 ? [] : [`structure warnings: ${span.warnings.join(", ")}`]),
	...section("Attributes", attributeLines(span.attributes, "  ")),
	...section(
		"Events",
		span.events.flatMap(({ attributes, name, timeNs }) => [
			`  ${offset(timeNs, span.startTimeNs)} ${oneLine(name)}`,
			...attributeLines(attributes, "    "),
		]),
	),
	...section(
		"Links",
		span.links.flatMap((link) => [
			`  trace ${link.traceId} · span ${link.spanId}`,
			...attributeLines(link.attributes, "    "),
		]),
	),
	...origin(span.resource, span.scope),
	...dropped(
		(span.droppedAttributesCount ?? 0) +
			span.events.reduce((sum, event) => sum + (event.droppedAttributesCount ?? 0), 0),
		"attribute",
	),
	...dropped(span.droppedEventsCount, "event"),
	...dropped(span.droppedLinksCount, "link"),
	"",
	span.logCount === 0
		? "No logs reference this span."
		: `${count(span.logCount, "log")}: belfry logs --trace ${span.traceId} --span ${span.spanId} --sort oldest`,
	`Whole trace: belfry trace ${span.traceId}`,
];

export const renderLog = (log: LogDetail, emphasis: Emphasis): ReadonlyArray<string> => {
	const label = severityLabel(log.severityNumber, log.severityText);
	return [
		`${(log.severityNumber ?? 0) >= 17 ? emphasis.failure(label) : label} log ${log.id}`,
		`${escapeControls(serviceName(log.service))} · ${formatInstant(logTimeNs(log))}`,
		...(log.eventName === undefined || log.eventName === "" ? [] : [`event: ${oneLine(log.eventName)}`]),
		...(log.traceId === undefined
			? ["Not linked to a trace: it was logged outside a span, or the logger does not record the span context."]
			: [`trace: ${log.traceId}`, ...(log.spanId === undefined ? [] : [`span: ${log.spanId}`])]),
		"",
		"Body:",
		`  ${block(plainValue(log.body), "  ")}`,
		...section("Attributes", attributeLines(log.attributes, "  ")),
		...origin(log.resource, log.scope),
		...dropped(log.droppedAttributesCount, "attribute"),
		...(log.traceId === undefined ? [] : ["", `Whole trace: belfry trace ${log.traceId}`]),
	];
};

const origin = (resource: ResourceDetail, scope: ScopeDetail): ReadonlyArray<string> => [
	...section("Resource", attributeLines(resource.attributes, "  ")),
	...section("Instrumentation", [`  ${scopeName(scope)}`, ...attributeLines(scope.attributes ?? {}, "    ")]),
];

const section = (title: string, lines: ReadonlyArray<string>): ReadonlyArray<string> =>
	lines.length === 0 ? [] : ["", `${title}:`, ...lines];

/** The SDK discarded these before export, so no Belfry command can show them. */
const dropped = (amount: number | undefined, noun: string): ReadonlyArray<string> =>
	amount === undefined || amount === 0 ? [] : [`The application's SDK dropped ${count(amount, noun)} before export.`];

const offset = (timeNs: bigint, startNs: bigint): string =>
	timeNs < startNs ? `-${formatNanoseconds(startNs - timeNs)}` : `+${formatNanoseconds(timeNs - startNs)}`;

const columns = (rows: ReadonlyArray<ReadonlyArray<string>>): ReadonlyArray<string> => {
	const widths = [0, 1].map((column) => Math.max(0, ...rows.map((row) => visibleLength(row[column] ?? ""))));
	return rows.map(([first = "", second = "", rest = ""]) =>
		`  ${first}${" ".repeat((widths[0] ?? 0) - visibleLength(first))}  ${second}${" ".repeat((widths[1] ?? 0) - visibleLength(second))}  ${rest}`.trimEnd(),
	);
};

// Emphasis is the only source of escape sequences here: recorded text has already been escaped.
const visibleLength = (text: string): number => stripVTControlCharacters(text).length;
