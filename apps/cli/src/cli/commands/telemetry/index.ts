import { type FacetItemSchema, MAX_ATTRIBUTE_KEY_LENGTH, MAX_FACET_PREFIX_LENGTH } from "@belfry/query-api";
import type { LogDetail, TraceDetail, TraceSummary } from "@belfry/telemetry";
import { Console, Effect, Option } from "effect";
import { Argument, Command, Flag } from "effect/cli";

import { type Answer, type Connection, connect, withBody } from "../../../query/connection.js";
import { renderLog, renderSpan, renderTrace } from "../../../query/details.js";
import { invalidArgument } from "../../../query/failure.js";
import {
	checkText,
	parseAttributeFilters,
	parseSeverity,
	parseSpanId,
	parseTraceId,
	repeatFlag,
} from "../../../query/filters.js";
import { logTimeNs, renderErrorGroups, renderLogs, renderServices, renderTraces } from "../../../query/lists.js";
import { emphasisForOutput, runSearch, workspaceLink } from "../../../query/search.js";
import { count, escapeControls, oneLine, shellCommand } from "../../../query/text.js";
import { currentTimeNs, parseDuration } from "../../../query/time.js";
import {
	attributeFlag,
	cursorFlag,
	jsonFlag,
	limitFlag,
	rangeFlags,
	serviceFlag,
	textFlag,
	traceIdArgument,
	waitFlag,
} from "./flags.js";

const minuteNs = 60_000_000_000n;

export const servicesCommand = Command.make(
	"services",
	{ ...rangeFlags, limit: limitFlag(100, "Services"), cursor: cursorFlag, wait: waitFlag, json: jsonFlag },
	(flags) =>
		runSearch(
			{ ...flags, service: [] },
			{
				command: "services",
				noun: ["Service", "Services"],
				nothing: "No Service sent telemetry.",
				ask: (connection, { services: _services, ...query }) =>
					connection.ask((client) => client.services.listServices({ ...withBody, query })),
				render: renderServices,
				workspace: (state) => state,
			},
		),
).pipe(
	Command.withDescription("List the Services that sent telemetry, most recent first."),
	Command.withShortDescription("List Services that sent telemetry"),
	Command.withExamples([
		{ command: "belfry services", description: "See what is connected" },
		{ command: "belfry services --since 1m --wait 30s", description: "Wait for an application to connect" },
	]),
);

export const errorsCommand = Command.make(
	"errors",
	{
		...rangeFlags,
		service: serviceFlag,
		limit: limitFlag(20, "groups"),
		cursor: cursorFlag,
		wait: waitFlag,
		json: jsonFlag,
	},
	(flags) =>
		runSearch(flags, {
			command: "errors",
			noun: ["distinct error", "distinct errors"],
			nothing: "No errors were recorded.",
			emptyMeansSuccess: true,
			ask: (connection, payload) =>
				connection.ask((client) => client.errors.searchErrors({ ...withBody, payload })),
			render: renderErrorGroups,
			workspace: (state, groups) =>
				groups.length > 0 && groups.every(({ spanCount }) => spanCount === 0)
					? { ...state, signal: "logs", logQuery: { ...state.logQuery, minimumSeverity: 17 } }
					: { ...state, traceQuery: { ...state.traceQuery, status: "error" } },
		}),
).pipe(
	Command.withDescription(
		"Group failing spans and error logs by Service and message, most recent first. No errors only means success when the telemetry you expect has arrived, so check it with belfry traces first.",
	),
	Command.withShortDescription("Show what failed, grouped by message"),
	Command.withExamples([
		{ command: "belfry errors --since 5m", description: "See what failed in the last five minutes" },
		{ command: "belfry errors --service checkout", description: "See what failed in one Service" },
	]),
);

export const tracesCommand = Command.make(
	"traces",
	{
		...rangeFlags,
		service: serviceFlag,
		status: Flag.Literals("status", ["error", "ok", "active"]).pipe(
			Flag.withDescription("error: has a failing span. ok: finished without one. active: has an unfinished span"),
			Flag.optional,
		),
		operation: Flag.String("operation").pipe(
			Flag.withMetavar("text"),
			Flag.withDescription("Text in the name of the root span, such as a route"),
			Flag.optional,
		),
		minDuration: Flag.String("min-duration").pipe(
			Flag.withMetavar("duration"),
			Flag.withDescription("Only traces at least this long (250ms, 2s)"),
			Flag.optional,
		),
		maxDuration: Flag.String("max-duration").pipe(
			Flag.withMetavar("duration"),
			Flag.withDescription("Only traces at most this long"),
			Flag.optional,
		),
		text: textFlag,
		attribute: attributeFlag,
		sort: Flag.Literals("sort", ["newest", "oldest", "slowest"]).pipe(
			Flag.withDefault("newest"),
			Flag.withDescription("Order of results"),
		),
		limit: limitFlag(20, "traces"),
		cursor: cursorFlag,
		wait: waitFlag,
		json: jsonFlag,
	},
	(flags) =>
		Effect.gen(function* () {
			yield* checkText("--text", flags.text);
			yield* checkText("--operation", flags.operation);
			const attributes = yield* parseAttributeFilters(flags.attribute);
			const minimumDurationNs = yield* optionalDuration("--min-duration", flags.minDuration);
			const maximumDurationNs = yield* optionalDuration("--max-duration", flags.maxDuration);
			if (
				minimumDurationNs !== undefined &&
				maximumDurationNs !== undefined &&
				minimumDurationNs > maximumDurationNs
			) {
				return yield* Effect.fail(invalidArgument("--min-duration is longer than --max-duration."));
			}
			const filters = {
				attributes,
				sort: flags.sort,
				...(minimumDurationNs === undefined ? {} : { minimumDurationNs }),
				...(maximumDurationNs === undefined ? {} : { maximumDurationNs }),
				...(Option.isNone(flags.status) ? {} : { status: flags.status.value }),
				...(Option.isNone(flags.operation) ? {} : { operation: flags.operation.value }),
				...(Option.isNone(flags.text) ? {} : { text: flags.text.value }),
			};
			yield* runSearch<TraceSummary>(flags, {
				command: "traces",
				filters: [
					...repeatFlag("--status", flags.status),
					...repeatFlag("--operation", flags.operation),
					...repeatFlag("--min-duration", flags.minDuration),
					...repeatFlag("--max-duration", flags.maxDuration),
					...repeatFlag("--text", flags.text),
					...flags.attribute.flatMap((attribute) => ["--attribute", attribute]),
					...(flags.sort === "newest" ? [] : ["--sort", flags.sort]),
				],
				noun: ["trace", "traces"],
				attributes: { signal: "traces", filters: attributes },
				ask: (connection, request) =>
					connection.ask((client) =>
						client.traces.searchTraces({ ...withBody, payload: { ...request, ...filters } }),
					),
				render: renderTraces,
				workspace: (state) => ({ ...state, traceQuery: { ...state.traceQuery, ...filters } }),
			});
		}),
).pipe(
	Command.withDescription("Search traces. A trace matches a Service when any of its spans came from that Service."),
	Command.withShortDescription("Search traces"),
	Command.withExamples([
		{
			command: "belfry traces --service checkout --since 2m --wait 10s",
			description: "Find the request you just made, allowing time for it to arrive",
		},
		{ command: "belfry traces --sort slowest --since 1h", description: "Find slow requests" },
		{ command: 'belfry traces --text "card declined"', description: "Find traces by error message" },
		{ command: "belfry traces --attribute http.route=/checkout", description: "Find traces by attribute" },
	]),
);

const optionalDuration = (flag: string, value: Option.Option<string>) =>
	Option.isNone(value) ? Effect.succeed(undefined) : parseDuration(flag, value.value);

export const logsCommand = Command.make(
	"logs",
	{
		...rangeFlags,
		service: serviceFlag,
		severity: Flag.String("severity").pipe(
			Flag.withMetavar("level"),
			Flag.withDescription("This level or higher: trace, debug, info, warn, error, fatal, or 1 to 24"),
			Flag.optional,
		),
		maxSeverity: Flag.String("max-severity").pipe(
			Flag.withMetavar("level"),
			Flag.withDescription("This level or lower. A name covers its whole range"),
			Flag.optional,
		),
		trace: Flag.String("trace").pipe(
			Flag.withMetavar("trace-id"),
			Flag.withDescription(
				"Only logs from this trace. Searches as far back as one query can unless --since is given",
			),
			Flag.optional,
		),
		span: Flag.String("span").pipe(
			Flag.withMetavar("span-id"),
			Flag.withDescription("Only logs from this span. Needs --trace"),
			Flag.optional,
		),
		text: textFlag,
		attribute: attributeFlag,
		sort: Flag.Literals("sort", ["newest", "oldest"]).pipe(
			Flag.withDefault("newest"),
			Flag.withDescription("Order of results"),
		),
		limit: limitFlag(50, "logs"),
		cursor: cursorFlag,
		wait: waitFlag,
		json: jsonFlag,
	},
	(flags) =>
		Effect.gen(function* () {
			if (Option.isSome(flags.span) && Option.isNone(flags.trace)) {
				return yield* Effect.fail(
					invalidArgument("--span needs --trace, because span IDs are unique per trace."),
				);
			}
			yield* checkText("--text", flags.text);
			const attributes = yield* parseAttributeFilters(flags.attribute);
			const minimumSeverity = Option.isNone(flags.severity)
				? undefined
				: yield* parseSeverity("--severity", flags.severity.value, "lowest");
			const maximumSeverity = Option.isNone(flags.maxSeverity)
				? undefined
				: yield* parseSeverity("--max-severity", flags.maxSeverity.value, "highest");
			if (minimumSeverity !== undefined && maximumSeverity !== undefined && minimumSeverity > maximumSeverity) {
				return yield* Effect.fail(invalidArgument("--severity is higher than --max-severity."));
			}
			const filters = {
				attributes,
				sort: flags.sort,
				...(minimumSeverity === undefined ? {} : { minimumSeverity }),
				...(maximumSeverity === undefined ? {} : { maximumSeverity }),
				...(Option.isNone(flags.trace) ? {} : { traceId: yield* parseTraceId(flags.trace.value) }),
				...(Option.isNone(flags.span) ? {} : { spanId: yield* parseSpanId(flags.span.value) }),
				...(Option.isNone(flags.text) ? {} : { text: flags.text.value }),
			};
			yield* runSearch(flags, {
				command: "logs",
				filters: [
					...repeatFlag("--severity", flags.severity),
					...repeatFlag("--max-severity", flags.maxSeverity),
					...repeatFlag("--trace", flags.trace),
					...repeatFlag("--span", flags.span),
					...repeatFlag("--text", flags.text),
					...flags.attribute.flatMap((attribute) => ["--attribute", attribute]),
					...(flags.sort === "newest" ? [] : ["--sort", flags.sort]),
				],
				noun: ["log", "logs"],
				attributes: { signal: "logs", filters: attributes },
				defaultRange: Option.isSome(flags.trace) ? "maximum" : "configured",
				ask: (connection, request) =>
					connection.ask((client) =>
						client.logs.searchLogs({ ...withBody, payload: { ...request, ...filters } }),
					),
				render: renderLogs,
				workspace: (state) => ({ ...state, signal: "logs", logQuery: { ...state.logQuery, ...filters } }),
			});
		}),
).pipe(
	Command.withDescription("Search logs."),
	Command.withShortDescription("Search logs"),
	Command.withExamples([
		{ command: "belfry logs --service checkout --severity warn", description: "Read warnings and errors" },
		{
			command: "belfry logs --trace 4bf92f3577b34da6a3ce929d0e0e4736 --sort oldest",
			description: "Read everything logged during one trace",
		},
		{ command: 'belfry logs --text "payment failed" --since 1h', description: "Find logs by their text" },
	]),
);

type FacetItem = typeof FacetItemSchema.Type;

export const attributesCommand = Command.make(
	"attributes",
	{
		key: Argument.String("key").pipe(
			Argument.withDescription("List this attribute's values instead of all keys"),
			Argument.optional,
		),
		signal: Flag.Literals("signal", ["traces", "logs"]).pipe(
			Flag.withDefault("traces"),
			Flag.withDescription("Whether to read span or log attributes"),
		),
		prefix: Flag.String("prefix").pipe(
			Flag.withMetavar("text"),
			Flag.withDescription("Only keys or values that start with this"),
			Flag.optional,
		),
		...rangeFlags,
		service: serviceFlag,
		limit: limitFlag(50, "keys or values"),
		cursor: cursorFlag,
		json: jsonFlag,
	},
	({ key, prefix, signal, ...flags }) => {
		const target = Option.isNone(key)
			? ({ kind: "attribute-key" } as const)
			: ({ kind: "attribute-value", key: key.value } as const);
		const filterFlag = signal === "traces" ? "traces" : "logs";
		const search = runSearch<FacetItem>(
			{ ...flags, wait: Option.none() },
			{
				command: "attributes",
				filters: [
					...Option.match(key, { onNone: () => [], onSome: (value) => [value] }),
					"--signal",
					signal,
					...repeatFlag("--prefix", prefix),
				],
				noun: Option.isNone(key) ? ["attribute key", "attribute keys"] : ["value", "values"],
				maximumLimit: 100,
				ask: (connection, request) =>
					connection.ask((client) =>
						client.facets.listFacets({
							...withBody,
							payload: {
								...request,
								...target,
								signal,
								...(Option.isNone(prefix) ? {} : { prefix: prefix.value }),
							},
						}),
					),
				render: (items) => [
					...items.map(
						({ count: uses, value }) =>
							`${oneLine(value)} · ${count(uses, signal === "traces" ? "span" : "log")}`,
					),
					"",
					`Filter by one with: belfry ${filterFlag} --attribute ${Option.isNone(key) ? "<key>" : escapeControls(key.value)}=<value>`,
				],
				workspace: (state) => ({ ...state, signal }),
			},
		);
		return Effect.andThen(
			Effect.andThen(
				checkText("The attribute key", key, MAX_ATTRIBUTE_KEY_LENGTH),
				checkText("--prefix", prefix, MAX_FACET_PREFIX_LENGTH),
			),
			search,
		);
	},
).pipe(
	Command.withDescription(
		"List the attribute keys that can be filtered, or the values of one key. Keys that hold secrets, IDs, URLs, or long values are stored but cannot be filtered.",
	),
	Command.withShortDescription("List filterable attributes"),
	Command.withExamples([
		{ command: "belfry attributes --service checkout", description: "See which span attributes can be filtered" },
		{ command: "belfry attributes http.route", description: "See the values of one attribute" },
	]),
);

const printDetail = <A>(
	json: boolean,
	answer: Answer<A>,
	lines: () => ReadonlyArray<string>,
	link: () => string,
): Effect.Effect<void> => Console.log(json ? answer.body : [...lines(), "", link()].join("\n"));

export const traceCommand = Command.make(
	"trace",
	{
		traceId: traceIdArgument,
		limit: Flag.Int("limit").pipe(
			Flag.withDefault(100),
			Flag.withDescription("Most spans to print. Failing spans and their parents are always printed"),
		),
		json: jsonFlag,
	},
	({ json, limit, traceId: input }) =>
		Effect.gen(function* () {
			const traceId = yield* parseTraceId(input);
			if (limit < 1) return yield* Effect.fail(invalidArgument("--limit must be at least 1."));
			const connection = yield* connect;
			const trace = yield* connection.ask((client) =>
				client.traces.getTrace({ ...withBody, params: { traceId } }),
			);
			if (json) return yield* Console.log(trace.body);
			const logs = yield* loadTraceLogs(connection, trace.value);
			yield* printDetail(
				false,
				trace,
				() => renderTrace(trace.value, logs, limit, emphasisForOutput()),
				() => traceLink(connection.endpoint, trace.value),
			);
		}),
).pipe(
	Command.withDescription(
		"Show one trace: its failing spans with their exceptions, the span tree, and the logs written during it.",
	),
	Command.withShortDescription("Show one trace with its errors and logs"),
	Command.withExamples([
		{ command: "belfry trace 4bf92f3577b34da6a3ce929d0e0e4736", description: "Read a trace from belfry traces" },
	]),
);

const hourNs = 60n * minuteNs;

/**
 * The first logs of a trace, and its warnings and errors wherever they fall. A long trace can write hundreds of
 * ordinary logs before the one that matters.
 */
const loadTraceLogs = Effect.fnUntraced(function* (connection: Connection, trace: TraceDetail) {
	const { traceId } = trace;
	const { maxLookbackNs } = connection.configuration.query;
	// Clocks and batching can place a log outside its trace, so the range starts early and runs as long as it may.
	const fromNs = trace.startTimeNs - (maxLookbackNs > 2n * hourNs ? hourNs : maxLookbackNs / 2n);
	const toNs = fromNs + maxLookbackNs;
	const [first, important] = yield* Effect.all(
		[
			connection.ask((client) =>
				client.traces.getTraceLogs({ ...withBody, params: { traceId }, query: { limit: 100 } }),
			),
			connection.ask((client) =>
				client.logs.searchLogs({
					...withBody,
					payload: {
						fromNs,
						toNs,
						services: [],
						traceId,
						minimumSeverity: 13,
						attributes: [],
						sort: "oldest",
						limit: 100,
					},
				}),
			),
		],
		{ concurrency: "unbounded" },
	);
	const command = ["belfry", "logs", "--trace", traceId, "--sort", "oldest"];
	const withinReach = trace.startTimeNs > (yield* currentTimeNs) - maxLookbackNs + hourNs;
	return {
		first: first.value,
		important: important.value,
		command: shellCommand(
			withinReach ? command : [...command, "--since", fromNs.toString(), "--until", toNs.toString()],
		),
	};
});

/** Filters to the trace itself, because the Workspace closes a trace that its results do not include. */
const traceLink = (
	endpoint: string,
	trace: { readonly traceId: string; readonly startTimeNs: bigint; readonly endTimeNs?: bigint | undefined },
	spanId?: string,
): string =>
	workspaceLink(
		endpoint,
		{ fromNs: trace.startTimeNs - minuteNs, toNs: (trace.endTimeNs ?? trace.startTimeNs) + minuteNs },
		[],
		(state) => ({
			...state,
			selectedTraceId: trace.traceId,
			...(spanId === undefined ? {} : { selectedSpanId: spanId }),
			traceQuery: { ...state.traceQuery, traceId: trace.traceId },
		}),
	);

export const spanCommand = Command.make(
	"span",
	{
		traceId: traceIdArgument,
		spanId: Argument.String("span-id").pipe(Argument.withDescription("The 16-character span ID")),
		json: jsonFlag,
	},
	(input) =>
		Effect.gen(function* () {
			const params = { traceId: yield* parseTraceId(input.traceId), spanId: yield* parseSpanId(input.spanId) };
			const connection = yield* connect;
			const span = yield* connection.ask((client) => client.traces.getSpan({ ...withBody, params }));
			// The Workspace lists traces by when they started, which can be long before this span did.
			const trace = input.json
				? undefined
				: yield* connection.ask((client) =>
						client.traces.getTrace({ ...withBody, params: { traceId: params.traceId } }),
					);
			yield* printDetail(
				input.json,
				span,
				() => renderSpan(span.value, emphasisForOutput()),
				() => traceLink(connection.endpoint, trace?.value ?? span.value, params.spanId),
			);
		}),
).pipe(
	Command.withDescription("Show one span in full: every attribute, event, link, and its resource."),
	Command.withShortDescription("Show one span in full"),
	Command.withExamples([
		{
			command: "belfry span 4bf92f3577b34da6a3ce929d0e0e4736 00f067aa0ba902b7",
			description: "Read a span from belfry trace",
		},
	]),
);

export const logCommand = Command.make(
	"log",
	{ logId: Argument.String("log-id").pipe(Argument.withDescription("The log ID")), json: jsonFlag },
	({ json, logId }) =>
		Effect.gen(function* () {
			if (logId.trim() === "") return yield* Effect.fail(invalidArgument("The log ID is empty."));
			const connection = yield* connect;
			const log = yield* connection.ask((client) =>
				client.logs.getLog({ ...withBody, params: { logId: logId.trim() } }),
			);
			yield* printDetail(
				json,
				log,
				() => renderLog(log.value, emphasisForOutput()),
				() => logLink(connection.endpoint, log.value),
			);
		}),
).pipe(
	Command.withDescription("Show one log in full: its whole body, every attribute, and its resource."),
	Command.withShortDescription("Show one log in full"),
	Command.withExamples([
		{ command: "belfry log 7c9e6679-7425-40de-944b-e07fc1f90ae7", description: "Read a log from belfry logs" },
	]),
);

const logLink = (endpoint: string, log: LogDetail): string =>
	workspaceLink(
		endpoint,
		{ fromNs: logTimeNs(log) - minuteNs, toNs: logTimeNs(log) + minuteNs },
		[log.service],
		(state) => ({
			...state,
			signal: "logs",
			selectedLogId: log.id,
			logQuery: { ...state.logQuery, ...(log.traceId === undefined ? {} : { traceId: log.traceId }) },
		}),
	);

export const telemetryCommands = [
	servicesCommand,
	errorsCommand,
	tracesCommand,
	traceCommand,
	spanCommand,
	logsCommand,
	logCommand,
	attributesCommand,
] as const;
