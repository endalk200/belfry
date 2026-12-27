import type { BelfryConfiguration } from "@belfry/config";
import {
	type AttributeFilter,
	MAX_CURSOR_LENGTH,
	MAX_FACET_PREFIX_LENGTH,
	MAX_SERVICE_FILTERS,
	type Page,
	type ServiceSummary,
} from "@belfry/query-api";
import type { ServiceIdentity } from "@belfry/telemetry";
import { initialWorkspaceState, type WorkspaceState, workspaceToUrl } from "@belfry/workspace";
import { Console, Effect, Option } from "effect";

import { type Answer, type Connection, connect, withBody } from "./connection.js";
import { invalidArgument, QueryFailure, WaitTimedOut } from "./failure.js";
import { type ServiceSelection, selectServices, similarFirst } from "./services.js";
import {
	colorEmphasis,
	count,
	type Emphasis,
	escapeControls,
	plainEmphasis,
	serviceName,
	shellCommand,
} from "./text.js";
import { currentTimeNs, formatInstant, formatRoughDuration, parseDuration, parseInstant } from "./time.js";

export type TimeRange = { readonly fromNs: bigint; readonly toNs: bigint };

export type SearchFlags = {
	readonly since: Option.Option<string>;
	readonly until: Option.Option<string>;
	readonly service: ReadonlyArray<string>;
	readonly limit: number;
	readonly cursor: Option.Option<string>;
	readonly wait: Option.Option<string>;
	readonly json: boolean;
};

export type SearchRequest = TimeRange & {
	readonly services: ReadonlyArray<ServiceIdentity>;
	readonly limit: number;
	readonly cursor?: string;
};

export type Search<A> = {
	readonly command: string;
	/** The filters beyond the shared flags, as the arguments that would repeat them. */
	readonly filters?: ReadonlyArray<string>;
	readonly noun: readonly [singular: string, plural: string];
	/** Said instead of "No … matched." when the result is empty. */
	readonly nothing?: string;
	/** Whether a reader would take an empty result as good news, which is only true if telemetry arrived. */
	readonly emptyMeansSuccess?: boolean;
	/** Attribute filters, checked when nothing matched, because not every stored attribute can be filtered. */
	readonly attributes?: {
		readonly signal: "traces" | "logs";
		readonly filters: ReadonlyArray<AttributeFilter>;
	};
	readonly defaultRange?: "configured" | "maximum";
	readonly maximumLimit?: number;
	readonly ask: (connection: Connection, request: SearchRequest) => Effect.Effect<Answer<Page<A>>, QueryFailure>;
	readonly render: (items: ReadonlyArray<A>, emphasis: Emphasis) => ReadonlyArray<string>;
	readonly workspace: (state: WorkspaceState, items: ReadonlyArray<A>) => WorkspaceState;
};

const pollIntervalMs = 300;
const transientCodes = new Set(["query_timeout", "store_unavailable"]);

export const emphasisForOutput = (): Emphasis =>
	process.stdout.isTTY === true && (process.env.NO_COLOR ?? "") === "" ? colorEmphasis : plainEmphasis;

export const runSearch = <A>(flags: SearchFlags, search: Search<A>) =>
	Effect.gen(function* () {
		const nowNs = yield* currentTimeNs;
		const waitNs = Option.isNone(flags.wait) ? undefined : yield* parseDuration("--wait", flags.wait.value);
		if (waitNs !== undefined && (Option.isSome(flags.until) || Option.isSome(flags.cursor))) {
			return yield* Effect.fail(
				invalidArgument("--wait looks for new telemetry, so it cannot be combined with --until or --cursor."),
			);
		}
		const connection = yield* connect;
		const { maxLookbackNs, maxResults } = connection.configuration.query;
		const range = yield* resolveRange(flags, search.defaultRange ?? "configured", nowNs, connection.configuration);
		const maximumLimit = Math.min(maxResults, search.maximumLimit ?? maxResults);
		if (flags.limit < 1 || flags.limit > maximumLimit) {
			return yield* Effect.fail(invalidArgument(`--limit must be from 1 to ${maximumLimit}.`));
		}

		if (flags.service.some((name) => name.trim() === "")) {
			return yield* Effect.fail(invalidArgument("--service is empty."));
		}
		if (Option.isSome(flags.cursor) && flags.cursor.value.length > MAX_CURSOR_LENGTH) {
			return yield* Effect.fail(invalidArgument("--cursor is not a cursor that Belfry printed."));
		}

		const attempt = Effect.fnUntraced(function* (current: TimeRange) {
			const seen = flags.service.length === 0 ? [] : yield* connection.services(current);
			const selection = selectServices(flags.service, seen);
			if (selection.matched.length > MAX_SERVICE_FILTERS) {
				return yield* Effect.fail(
					invalidArgument(
						`--service matched ${selection.matched.length} Services, but a query can use at most ${MAX_SERVICE_FILTERS}. Add a namespace or environment.`,
					),
				);
			}
			// Without this, a Service that nothing matched would widen the search, and its link, to every Service.
			const services =
				flags.service.length > 0 && selection.matched.length === 0
					? selection.unmatched.slice(0, 1).map((name) => ({ name, environment: "not found" }))
					: selection.matched;
			const answer = yield* search.ask(connection, {
				...current,
				services,
				limit: flags.limit,
				...(Option.isNone(flags.cursor) ? {} : { cursor: flags.cursor.value }),
			});
			return { answer, range: current, seen, selection, services };
		});

		const deadlineMs = Date.now() + Number((waitNs ?? 0n) / 1_000_000n);
		let outcome = yield* Effect.result(attempt(range));
		while (
			Date.now() < deadlineMs &&
			(outcome._tag === "Success"
				? outcome.success.answer.value.items.length === 0
				: transientCodes.has(outcome.failure.code))
		) {
			yield* Effect.sleep(Math.min(pollIntervalMs, Math.max(1, deadlineMs - Date.now())));
			const latestNs = yield* currentTimeNs;
			// The end has to reach what arrives now, so a range that is already as long as allowed moves as a whole.
			const tooLong = latestNs - range.fromNs > maxLookbackNs;
			outcome = yield* Effect.result(
				attempt({ fromNs: tooLong ? latestNs - maxLookbackNs : range.fromNs, toNs: latestNs }),
			);
		}
		const result = yield* Effect.fromResult(outcome);
		const { items, nextCursor, truncated } = result.answer.value;
		const notes: Array<string> = [];

		if (items.length === 0) {
			if (waitNs !== undefined) notes.push(`Waited ${formatRoughDuration(waitNs)} for a match.`);
			notes.push(...(yield* explainNothing(connection, flags, result, nowNs, search.emptyMeansSuccess === true)));
			notes.push(...(yield* explainAttributes(connection, result.range, search.attributes)));
		} else if (result.selection.unmatched.length > 0) {
			notes.push(
				`No Service matched ${result.selection.unmatched.map((name) => `"${name}"`).join(", ")} in this time range.`,
			);
		}

		if (flags.json) {
			yield* Console.log(result.answer.body);
			if (notes.length > 0) yield* Console.error(notes.join("\n"));
		} else {
			const lines =
				items.length === 0
					? [
							search.nothing ?? `No ${search.noun[1]} matched.`,
							searched(result.range, result.selection.matched, search),
						]
					: [
							[
								`${count(items.length, ...search.noun)}${truncated ? ", with more available" : ""}`,
								searched(result.range, result.selection.matched, search),
							].join(" · "),
							"",
							...search.render(items, emphasisForOutput()),
						];
			lines.push(...notes);
			if (truncated && nextCursor !== undefined) {
				lines.push(
					"",
					"Next page:",
					`  ${shellCommand([
						"belfry",
						search.command,
						...(search.filters ?? []),
						// In full, so that a Service that arrives later under the same name does not change the query.
						...result.selection.matched.flatMap((service) => ["--service", serviceName(service)]),
						"--since",
						result.range.fromNs.toString(),
						"--until",
						result.range.toNs.toString(),
						"--limit",
						String(flags.limit),
						"--cursor",
						nextCursor,
					])}`,
				);
			}
			lines.push(
				"",
				workspaceLink(connection.endpoint, result.range, result.services, (state) =>
					search.workspace(state, items),
				),
			);
			yield* Console.log(lines.join("\n"));
		}
		if (items.length === 0 && waitNs !== undefined) return yield* Effect.fail(new WaitTimedOut());
	});

export const resolveRange = (
	flags: Pick<SearchFlags, "since" | "until">,
	defaultRange: "configured" | "maximum",
	nowNs: bigint,
	configuration: BelfryConfiguration,
): Effect.Effect<TimeRange, QueryFailure> =>
	Effect.gen(function* () {
		const { maxLookbackNs } = configuration.query;
		const toNs = Option.isNone(flags.until) ? nowNs : yield* parseInstant("--until", flags.until.value, nowNs);
		const fromNs = Option.isSome(flags.since)
			? yield* parseInstant("--since", flags.since.value, nowNs)
			: toNs -
				(defaultRange === "maximum"
					? maxLookbackNs
					: BigInt(configuration.interfaces.defaultRangeMinutes) * 60_000_000_000n);
		if (fromNs > toNs) {
			return yield* Effect.fail(
				invalidArgument(
					`The range starts at ${formatInstant(fromNs)}, which is after it ends at ${formatInstant(toNs)}. Check --since${Option.isNone(flags.until) ? "" : " and --until"}.`,
				),
			);
		}
		if (toNs - fromNs > maxLookbackNs) {
			return yield* Effect.fail(
				new QueryFailure({
					code: "range_too_large",
					message: `The range covers ${formatRoughDuration(toNs - fromNs)}, but one query can cover at most ${formatRoughDuration(maxLookbackNs)}. Use a later --since or an earlier --until. The limit is query.max_lookback_days in the Belfry configuration.`,
				}),
			);
		}
		return { fromNs, toNs };
	});

const searched = (
	range: TimeRange,
	services: ReadonlyArray<ServiceIdentity>,
	{ filters = [] }: Pick<Search<unknown>, "filters">,
): string =>
	[
		`${formatInstant(range.fromNs)} to ${formatInstant(range.toNs)}`,
		...(services.length === 0 ? [] : [services.map(serviceName).join(", ")]),
		...(filters.length === 0 ? [] : [shellCommand(filters)]),
	]
		.map(escapeControls)
		.join(" · ");

/** Says whether an empty result means that nothing happened or that nothing arrived. */
const explainNothing = (
	connection: Connection,
	flags: SearchFlags,
	{
		range,
		seen,
		selection,
	}: {
		readonly range: TimeRange;
		readonly seen: ReadonlyArray<ServiceSummary>;
		readonly selection: ServiceSelection;
	},
	nowNs: bigint,
	emptyMeansSuccess: boolean,
) =>
	Effect.gen(function* () {
		const lookbackNs = connection.configuration.query.maxLookbackNs;
		const retained = yield* connection.services({ fromNs: nowNs - lookbackNs, toNs: nowNs });
		if (retained.length === 0) {
			return [
				`No Service has sent telemetry in the last ${formatRoughDuration(lookbackNs)}.`,
				"To find out why, run: belfry doctor",
			];
		}
		const active =
			flags.service.length === 0
				? yield* connection.services(range)
				: selectServices(flags.service, seen).summaries;
		const lines: Array<string> = [];
		if (active.length > 0) {
			lines.push(`Received in this range: ${listed(active, received)}.`);
		} else {
			const what =
				flags.service.length === 0
					? "Nothing arrived in this range"
					: `Nothing arrived from ${flags.service.map((name) => `"${name}"`).join(" or ")} in this range`;
			lines.push(`${what}${emptyMeansSuccess ? ", so this does not show that the operation succeeded" : ""}.`);
			if (flags.service.length === 0) {
				lines.push(`Last received: ${listed(retained.slice(0, 1), lastSeen(nowNs))}.`);
			}
		}
		for (const name of selection.unmatched) {
			const earlier = selectServices([name], retained).summaries;
			lines.push(
				earlier.length > 0
					? `"${name}" last sent telemetry earlier: ${listed(earlier, lastSeen(nowNs))}.`
					: `No Service matches "${name}". Known Services: ${listed(similarFirst(name, retained), ({ service }) => serviceName(service))}.`,
				`To find out why, run: ${shellCommand(["belfry", "doctor", "--service", name])}`,
			);
		}
		return lines;
	}).pipe(
		// The explanation is extra. The answer itself is known, so a slow lookup must not turn it into a failure.
		Effect.catch(() => Effect.succeed(["Belfry could not check when these Services last sent telemetry."])),
	);

/** An attribute that is stored but not indexed never matches, which looks just like an operation that never ran. */
const explainAttributes = (connection: Connection, range: TimeRange, attributes: Search<unknown>["attributes"]) => {
	const signal = attributes?.signal ?? "traces";
	return Effect.forEach(attributes?.filters ?? [], ({ key }) =>
		connection
			.ask((client) =>
				client.facets.listFacets({
					...withBody,
					payload: {
						...range,
						signal,
						kind: "attribute-key",
						services: [],
						prefix: key.slice(0, MAX_FACET_PREFIX_LENGTH),
						limit: 100,
					},
				}),
			)
			.pipe(
				Effect.map(({ value }) =>
					value.truncated || value.items.some((item) => item.value === key)
						? []
						: [
								`No ${signal === "logs" ? "log" : "span"} in this range can be filtered by "${key}". Belfry stores every attribute, but does not index IDs, URLs, secrets, or long values. Repeat the search without this filter, or see what can be filtered with: belfry attributes --signal ${signal}`,
							],
				),
				Effect.catch(() => Effect.succeed([])),
			),
	).pipe(Effect.map((notes) => notes.flat()));
};

const maxListedServices = 8;

const listed = (services: ReadonlyArray<ServiceSummary>, describe: (summary: ServiceSummary) => string): string =>
	[
		...services.slice(0, maxListedServices).map((summary) => escapeControls(describe(summary))),
		...(services.length > maxListedServices ? [`and ${services.length - maxListedServices} more`] : []),
	].join(", ");

const received = ({ logCount, service, spanCount }: ServiceSummary): string =>
	`${serviceName(service)} (${count(spanCount, "span")}, ${count(logCount, "log")})`;

export const lastSeen =
	(nowNs: bigint) =>
	({ lastSeenNs, service }: ServiceSummary): string =>
		`${serviceName(service)} ${formatRoughDuration(nowNs - lastSeenNs)} ago (${formatInstant(lastSeenNs)})`;

/** A fixed range rather than a live one, so the link still shows the same evidence later. */
export const workspaceLink = (
	endpoint: string,
	range: TimeRange,
	services: ReadonlyArray<ServiceIdentity>,
	adjust: (state: WorkspaceState) => WorkspaceState,
): string => {
	const { liveRangeDurationNs: _live, ...initial } = initialWorkspaceState();
	const state = adjust({
		...initial,
		serviceFilter: services,
		traceQuery: { ...initial.traceQuery, ...range, services },
		logQuery: { ...initial.logQuery, ...range, services },
	});
	return `Open in the browser: ${endpoint}${workspaceToUrl(state)}`;
};
