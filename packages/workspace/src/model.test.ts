import type { LogSummary, ServiceIdentity, SpanDetail } from "@belfry/telemetry";
import { assert, describe, it } from "@effect/vitest";
import { advanceWorkspaceTimeRange, buildTraceWaterfall, initialWorkspaceState, transitionWorkspace } from "./model.js";

const checkoutService: ServiceIdentity = {
	namespace: "shop",
	name: "checkout",
	environment: "development",
};

const paymentService: ServiceIdentity = {
	namespace: "shop",
	name: "payment",
	environment: "development",
};

describe("Telemetry Workspace", () => {
	it("bypasses Service Filters while moving through complete correlated logs", () => {
		const filtered = transitionWorkspace(initialWorkspaceState(), {
			type: "service-filter-changed",
			services: [checkoutService, paymentService],
		});
		const previouslyFiltered = transitionWorkspace(filtered, {
			type: "log-query-changed",
			query: {
				text: "old search",
				minimumSeverity: 17,
				attributes: [{ key: "http.route", operator: "equals", value: "/old" }],
			},
		});
		const selected = transitionWorkspace(previouslyFiltered, {
			type: "trace-selected",
			traceId: "4bf92f3577b34da6a3ce929d0e0e4736",
			spanId: "00f067aa0ba902b7",
		});
		const logs = transitionWorkspace(selected, { type: "trace-logs-opened" });

		assert.deepStrictEqual(logs.serviceFilter, []);
		assert.deepStrictEqual(logs.logQuery.services, []);
		assert.strictEqual(logs.signal, "logs");
		assert.strictEqual(logs.logQuery.traceId, "4bf92f3577b34da6a3ce929d0e0e4736");
		assert.strictEqual(logs.logQuery.spanId, undefined);
		assert.strictEqual(logs.logQuery.text, undefined);
		assert.strictEqual(logs.logQuery.minimumSeverity, undefined);
		assert.deepStrictEqual(logs.logQuery.attributes, []);
		assert.strictEqual(logs.logQuery.sort, "oldest");
		assert.deepStrictEqual(logs.logCorrelation, {
			traceId: "4bf92f3577b34da6a3ce929d0e0e4736",
		});
		assert.strictEqual(logs.selectedTraceId, "4bf92f3577b34da6a3ce929d0e0e4736");
	});

	it("opens a correlated log's complete trace and focuses its span", () => {
		const log: Pick<LogSummary, "id" | "traceId" | "spanId"> = {
			id: "log-17",
			traceId: "4bf92f3577b34da6a3ce929d0e0e4736",
			spanId: "00f067aa0ba902b7",
		};
		const filtered = transitionWorkspace(initialWorkspaceState(), {
			type: "service-filter-changed",
			services: [checkoutService],
		});
		const selectedLog = transitionWorkspace(filtered, {
			type: "log-selected",
			log,
		});
		const trace = transitionWorkspace(selectedLog, { type: "correlated-trace-opened" });

		assert.strictEqual(trace.signal, "traces");
		assert.strictEqual(trace.selectedTraceId, log.traceId);
		assert.strictEqual(trace.selectedSpanId, log.spanId);
		assert.strictEqual(trace.selectedLogId, undefined);
		assert.deepStrictEqual(trace.serviceFilter, []);
		assert.deepStrictEqual(trace.traceQuery.services, []);
	});

	it("falls back explicitly when a selected record disappears on refresh", () => {
		const selected = transitionWorkspace(initialWorkspaceState(), {
			type: "trace-selected",
			traceId: "4bf92f3577b34da6a3ce929d0e0e4736",
			spanId: "00f067aa0ba902b7",
		});
		const retained = transitionWorkspace(selected, {
			type: "results-refreshed",
			signal: "traces",
			ids: [selected.selectedTraceId ?? ""],
			truncated: false,
		});
		const retainedBeyondPage = transitionWorkspace(retained, {
			type: "results-refreshed",
			signal: "traces",
			ids: [],
			truncated: true,
		});
		const removed = transitionWorkspace(retainedBeyondPage, {
			type: "results-refreshed",
			signal: "traces",
			ids: [],
			truncated: false,
		});

		assert.strictEqual(retained.selectedTraceId, selected.selectedTraceId);
		assert.strictEqual(retainedBeyondPage.selectedTraceId, selected.selectedTraceId);
		assert.strictEqual(removed.selectedTraceId, undefined);
		assert.strictEqual(removed.selectedSpanId, undefined);
	});

	it("selects one default span whether none is chosen or the chosen one is gone", () => {
		const root = span({ spanId: "aaaaaaaaaaaaaaaa", parentSpanId: undefined, startTimeNs: 100n, endTimeNs: 300n });
		const child = span({
			spanId: "bbbbbbbbbbbbbbbb",
			parentSpanId: root.spanId,
			startTimeNs: 90n,
			endTimeNs: 200n,
		});
		const healthy = { traceId: root.traceId, rootSpanId: root.spanId, spans: [child, root] };
		const failing = { ...healthy, spans: [root, { ...child, status: { code: 2 as const } }] };
		const selectedSpanAfterLoading = (spanId: string | undefined, trace: typeof healthy) =>
			transitionWorkspace(
				transitionWorkspace(initialWorkspaceState(), {
					type: "trace-selected",
					traceId: root.traceId,
					...(spanId === undefined ? {} : { spanId }),
				}),
				{ type: "trace-detail-loaded", trace },
			).selectedSpanId;

		assert.strictEqual(selectedSpanAfterLoading(undefined, healthy), root.spanId);
		assert.strictEqual(selectedSpanAfterLoading("ffffffffffffffff", healthy), root.spanId);
		assert.strictEqual(selectedSpanAfterLoading(undefined, failing), child.spanId);
		assert.strictEqual(selectedSpanAfterLoading("ffffffffffffffff", failing), child.spanId);
		assert.strictEqual(selectedSpanAfterLoading(root.spanId, failing), root.spanId);
	});

	it("closes a correlated log when a span, another signal, or trace removal takes its place", () => {
		const withLog = transitionWorkspace(
			transitionWorkspace(initialWorkspaceState(), {
				type: "trace-selected",
				traceId: "4bf92f3577b34da6a3ce929d0e0e4736",
			}),
			{ type: "log-selected", log: { id: "log-17" } },
		);
		const replaced = [
			transitionWorkspace(withLog, {
				type: "span-selected",
				traceId: "4bf92f3577b34da6a3ce929d0e0e4736",
				spanId: "00f067aa0ba902b7",
			}),
			transitionWorkspace(withLog, { type: "signal-changed", signal: "logs" }),
			transitionWorkspace(withLog, { type: "results-refreshed", signal: "traces", ids: [], truncated: false }),
		];

		assert.strictEqual(withLog.selectedLogId, "log-17");
		assert.deepStrictEqual(
			replaced.map((state) => [state.selectedLogId, state.selectedLogContext]),
			[
				[undefined, undefined],
				[undefined, undefined],
				[undefined, undefined],
			],
		);
	});

	it("promotes a scalar detail attribute into the active signal filter", () => {
		const filtered = transitionWorkspace(initialWorkspaceState(2_000_000_000_000n), {
			type: "attribute-filter-promoted",
			signal: "traces",
			key: "http.method",
			value: "GET",
		});

		assert.deepStrictEqual(filtered.traceQuery.attributes, [
			{ key: "http.method", operator: "equals", value: "GET" },
		]);
		assert.strictEqual(filtered.traceQuery.cursor, undefined);
	});

	it("advances a live recent range without changing its duration", () => {
		const initial = initialWorkspaceState(2_000_000_000_000n);
		const advanced = advanceWorkspaceTimeRange(initial, 2_060_000_000_000n);

		assert.strictEqual(advanced.traceQuery.toNs, 2_060_000_000_000n);
		assert.strictEqual(advanced.traceQuery.fromNs, 1_160_000_000_000n);
		assert.strictEqual(advanced.logQuery.toNs, 2_060_000_000_000n);
	});

	it("derives the initial live window from the configured interface range", () => {
		const initial = initialWorkspaceState(2_000_000_000_000n, 30);

		assert.strictEqual(initial.traceQuery.fromNs, 200_000_000_000n);
		assert.strictEqual(initial.liveRangeDurationNs, 1_800_000_000_000n);
	});

	it("owns filter clearing, live-range presets, and detail closing for every renderer", () => {
		const initial = initialWorkspaceState(2_000_000_000_000n);
		const filtered = transitionWorkspace(initial, {
			type: "trace-query-changed",
			query: { text: "checkout", status: "error", sort: "slowest" },
		});
		const cleared = transitionWorkspace(filtered, { type: "filters-cleared" });
		assert.strictEqual(cleared.traceQuery.text, undefined);
		assert.strictEqual(cleared.traceQuery.status, undefined);
		assert.strictEqual(cleared.traceQuery.sort, "slowest");
		assert.strictEqual(cleared.traceQuery.fromNs, initial.traceQuery.fromNs);

		const ranged = transitionWorkspace(cleared, {
			type: "live-range-changed",
			toNs: 3_000_000_000_000n,
			durationNs: 300_000_000_000n,
		});
		assert.strictEqual(ranged.traceQuery.fromNs, 2_700_000_000_000n);
		assert.strictEqual(ranged.logQuery.toNs, 3_000_000_000_000n);
		assert.strictEqual(ranged.liveRangeDurationNs, 300_000_000_000n);

		const selected = transitionWorkspace(ranged, {
			type: "trace-selected",
			traceId: "4bf92f3577b34da6a3ce929d0e0e4736",
			spanId: "00f067aa0ba902b7",
		});
		const closed = transitionWorkspace(selected, { type: "detail-closed", detail: "trace" });
		assert.strictEqual(closed.selectedTraceId, undefined);
		assert.strictEqual(closed.selectedSpanId, undefined);
	});

	it("orders a waterfall parent-before-child and identifies structural warnings", () => {
		const spans = [
			span({ spanId: "bbbbbbbbbbbbbbbb", parentSpanId: "aaaaaaaaaaaaaaaa", startTimeNs: 120n, endTimeNs: 180n }),
			span({ spanId: "dddddddddddddddd", parentSpanId: "eeeeeeeeeeeeeeee", startTimeNs: 130n, endTimeNs: 150n }),
			span({ spanId: "aaaaaaaaaaaaaaaa", parentSpanId: undefined, startTimeNs: 100n, endTimeNs: 200n }),
			span({
				spanId: "cccccccccccccccc",
				parentSpanId: "aaaaaaaaaaaaaaaa",
				startTimeNs: 110n,
				endTimeNs: undefined,
			}),
		];

		const rows = buildTraceWaterfall(spans, new Set());

		assert.deepStrictEqual(
			rows.map((row) => [row.span.spanId, row.depth]),
			[
				["aaaaaaaaaaaaaaaa", 0],
				["cccccccccccccccc", 1],
				["bbbbbbbbbbbbbbbb", 1],
				["dddddddddddddddd", 0],
			],
		);
		assert.include(rows[1]?.warnings ?? [], "running-span");
		assert.include(rows[3]?.warnings ?? [], "missing-parent");
	});

	it("hides descendants of a collapsed span without losing their detail", () => {
		const spans = [
			span({ spanId: "aaaaaaaaaaaaaaaa", parentSpanId: undefined, startTimeNs: 100n, endTimeNs: 300n }),
			span({ spanId: "bbbbbbbbbbbbbbbb", parentSpanId: "aaaaaaaaaaaaaaaa", startTimeNs: 120n, endTimeNs: 200n }),
			span({ spanId: "cccccccccccccccc", parentSpanId: "bbbbbbbbbbbbbbbb", startTimeNs: 140n, endTimeNs: 180n }),
		];

		const rows = buildTraceWaterfall(spans, new Set(["aaaaaaaaaaaaaaaa"]));

		assert.deepStrictEqual(
			rows.map((row) => row.span.spanId),
			["aaaaaaaaaaaaaaaa"],
		);
		assert.strictEqual(rows[0]?.hiddenDescendantCount, 2);
	});

	it("scopes collapsed spans to the selected trace", () => {
		const first = transitionWorkspace(initialWorkspaceState(), {
			type: "trace-selected",
			traceId: "4bf92f3577b34da6a3ce929d0e0e4736",
			spanId: "aaaaaaaaaaaaaaaa",
		});
		const collapsed = transitionWorkspace(first, { type: "span-collapse-toggled", spanId: "aaaaaaaaaaaaaaaa" });
		const sameTrace = transitionWorkspace(collapsed, {
			type: "trace-selected",
			traceId: "4bf92f3577b34da6a3ce929d0e0e4736",
		});
		const nextTrace = transitionWorkspace(sameTrace, {
			type: "trace-selected",
			traceId: "11111111111111111111111111111111",
		});

		assert.deepStrictEqual(sameTrace.collapsedSpanIds, ["aaaaaaaaaaaaaaaa"]);
		assert.deepStrictEqual(nextTrace.collapsedSpanIds, []);
	});
});

const span = (overrides: Pick<SpanDetail, "spanId" | "parentSpanId" | "startTimeNs" | "endTimeNs">): SpanDetail => ({
	traceId: "4bf92f3577b34da6a3ce929d0e0e4736",
	name: overrides.spanId,
	service: checkoutService,
	kind: 2,
	status: { code: 0 },
	attributes: {},
	events: [],
	links: [],
	resource: { attributes: {} },
	scope: { name: "test" },
	logCount: 0,
	warnings: [],
	...overrides,
});
