import type { Page, ServiceSummary } from "@belfry/query-api";
import type { TraceSummary } from "@belfry/telemetry";
import { afterEach, assert, beforeEach, describe, it, vi } from "@effect/vitest";

import type { WorkspaceDataSource } from "./data-source.js";
import { makeWorkspaceSession, type WorkspaceHost, type WorkspaceSessionOptions } from "./session.js";
import { workspaceScenario } from "./test-support.js";

const { traceId, spanId, childSpanId, logId, traceSummary, traceDetail, logSummary, logDetail } = workspaceScenario;
const otherTraceId = "11111111111111111111111111111111";
const refreshIntervalMs = 2_000;

describe("Workspace session", () => {
	let stop = () => {};

	beforeEach(() => {
		vi.useFakeTimers({ now: Date.parse("2026-06-14T07:00:00Z") });
	});
	afterEach(() => {
		stop();
		stop = () => {};
		vi.useRealTimers();
	});

	const open = async (path: string, options: Partial<WorkspaceSessionOptions> & { source?: Source } = {}) => {
		const { source = makeSource(), ...overrides } = options;
		const host = makeHost(path);
		const session = makeWorkspaceSession({
			host,
			connect: async () => source.dataSource,
			refreshIntervalMs,
			...overrides,
		});
		stop = session.start();
		await settle();
		return { host, session, source };
	};

	it("loads results, Services, and the trace and log named by the address", async () => {
		const { host, session } = await open(`/traces/${traceId}?log=${logId}`);
		const { error, log, phase, results, services, trace, workspace } = session.snapshot();

		assert.strictEqual(phase, "ready");
		assert.strictEqual(error, "");
		assert.strictEqual(services.length, 1);
		assert.deepStrictEqual(results, { signal: "traces", items: [traceSummary], truncated: false });
		assert.strictEqual(trace?.status === "loaded" && trace.detail.traceId, traceId);
		assert.strictEqual(log?.status === "loaded" && log.detail.id, logId);
		// The default span joins the address without a history entry or closing the linked log.
		assert.strictEqual(workspace.selectedSpanId, spanId);
		assert.strictEqual(host.url().searchParams.get("span"), spanId);
		assert.strictEqual(host.entries.length, 1);
	});

	it("ignores a slow reply that a newer query replaced, even from a source that cannot cancel", async () => {
		const source = makeSource();
		const replies: Array<(page: Page<TraceSummary>) => void> = [];
		source.replace("searchTraces", () => new Promise((resolve) => replies.push(resolve)));
		const { session } = await open("/traces?paused=1", { source });

		session.dispatch({ type: "trace-query-changed", query: { text: "newer" } });
		await settle();
		replies[1]?.(page([{ ...traceSummary, rootOperation: "newer" }]));
		await settle();
		replies[0]?.(page([{ ...traceSummary, rootOperation: "older" }]));
		await settle();

		assert.isTrue(source.calls("searchTraces")[0]?.signal?.aborted);
		assert.strictEqual(resultNames(session.snapshot().results), "newer");
	});

	it("does not show a log that finished loading after another was opened", async () => {
		const source = makeSource();
		const replies = new Map<string, () => void>();
		source.replace(
			"getLog",
			(id) => new Promise((resolve) => replies.set(id, () => resolve({ ...logDetail, id }))),
		);
		const { session } = await open("/logs?paused=1&log=first", { source });

		session.dispatch({ type: "log-selected", log: { id: "second" } });
		replies.get("second")?.();
		await settle();
		replies.get("first")?.();
		await settle();
		const { log } = session.snapshot();
		assert.strictEqual(log?.status === "loaded" && log.detail.id, "second");
	});

	it("does not show a trace that finished loading after another was opened", async () => {
		const source = makeSource();
		const replies = new Map<string, () => void>();
		source.replace(
			"getTrace",
			(id) => new Promise((resolve) => replies.set(id, () => resolve({ ...traceDetail, traceId: id }))),
		);
		const { session } = await open(`/traces/${traceId}?paused=1`, { source });

		session.dispatch({ type: "trace-selected", traceId: otherTraceId });
		replies.get(traceId)?.();
		await settle();
		assert.strictEqual(session.snapshot().trace?.status, "loading");

		replies.get(otherTraceId)?.();
		await settle();
		const { trace } = session.snapshot();
		assert.strictEqual(trace?.status === "loaded" && trace.detail.traceId, otherTraceId);
	});

	it("moves a live range forward on each interval, but not while paused or hidden", async () => {
		const { host, session, source } = await open("/traces");
		const openedAt = session.snapshot().workspace.traceQuery.toNs;
		const searches = () => source.calls("searchTraces").length;
		const before = searches();

		await vi.advanceTimersByTimeAsync(refreshIntervalMs);
		assert.strictEqual(searches(), before + 1);
		assert.strictEqual(session.snapshot().workspace.traceQuery.toNs - openedAt, 2_000_000_000n);

		host.setVisible(false);
		await vi.advanceTimersByTimeAsync(refreshIntervalMs * 3);
		assert.strictEqual(searches(), before + 1);
		host.setVisible(true);
		await settle();
		assert.strictEqual(searches(), before + 2);

		session.dispatch({ type: "refresh-pause-toggled" });
		await vi.advanceTimersByTimeAsync(refreshIntervalMs * 3);
		assert.strictEqual(searches(), before + 2);
		session.refresh();
		await settle();
		assert.strictEqual(searches(), before + 3);
	});

	it("tells a Store without telemetry from a range without any, until telemetry arrives", async () => {
		const source = makeSource();
		const listed = { inRange: false, retained: false, broken: true };
		source.replace("listServices", async (fromNs, toNs) => {
			const wholeHistory = toNs - fromNs > 3_600_000_000_000n;
			if (wholeHistory && listed.broken) throw new Error("query timed out");
			return (wholeHistory ? listed.retained : listed.inRange)
				? page([{ service: { name: "checkout" } } as ServiceSummary])
				: page([]);
		});
		const { session } = await open("/traces", { source });
		// A failed check says nothing either way, and is repeated.
		assert.isFalse(session.snapshot().storeEmpty);
		listed.broken = false;
		await vi.advanceTimersByTimeAsync(10_000);
		assert.isTrue(session.snapshot().storeEmpty);

		listed.retained = true;
		await vi.advanceTimersByTimeAsync(10_000);
		assert.isFalse(session.snapshot().storeEmpty);
		const calls = source.calls("listServices").length;
		await vi.advanceTimersByTimeAsync(10_000);
		assert.strictEqual(source.calls("listServices").length, calls + 1);
	});

	it("refetches Services every ten seconds rather than on every refresh", async () => {
		const { source } = await open("/traces");

		await vi.advanceTimersByTimeAsync(8_000);
		assert.strictEqual(source.calls("listServices").length, 1);
		await vi.advanceTimersByTimeAsync(2_000);
		assert.strictEqual(source.calls("listServices").length, 2);
	});

	it("reloads the open trace when its summary changes and at least every ten seconds", async () => {
		const { session, source } = await open(`/traces/${traceId}`);
		const traceLoads = () => source.calls("getTrace").length;
		assert.strictEqual(traceLoads(), 1);

		await vi.advanceTimersByTimeAsync(refreshIntervalMs);
		assert.strictEqual(traceLoads(), 1);

		source.replace("searchTraces", async () => page([{ ...traceSummary, spanCount: 3 }]));
		source.replace("getTrace", async () => ({ ...traceDetail, spanCount: 3 }));
		await vi.advanceTimersByTimeAsync(refreshIntervalMs);
		assert.strictEqual(traceLoads(), 2);
		const { trace } = session.snapshot();
		assert.strictEqual(trace?.status === "loaded" && trace.detail.spanCount, 3);

		await vi.advanceTimersByTimeAsync(10_000);
		assert.strictEqual(traceLoads(), 3);
	});

	it("reloads the open trace when it enters the results with a newer summary than its detail", async () => {
		const source = makeSource();
		source.replace("searchTraces", async () => ({ ...page([]), truncated: true }));
		const { session } = await open(`/traces/${traceId}?paused=1`, { source });
		assert.strictEqual(source.calls("getTrace").length, 1);

		source.replace("searchTraces", async () => page([{ ...traceSummary, spanCount: 3 }]));
		source.replace("getTrace", async () => ({ ...traceDetail, spanCount: 3 }));
		session.refresh();
		await settle();
		const { trace } = session.snapshot();
		assert.strictEqual(trace?.status === "loaded" && trace.detail.spanCount, 3);
		assert.strictEqual(source.calls("getTrace").length, 2);
	});

	it("loads a linked trace once when its detail arrives before the results", async () => {
		const source = makeSource();
		let reply = () => {};
		source.replace("searchTraces", () => new Promise((resolve) => (reply = () => resolve(page([traceSummary])))));
		const { session } = await open(`/traces/${traceId}?paused=1`, { source });
		assert.strictEqual(session.snapshot().trace?.status, "loaded");
		reply();
		await settle();
		assert.strictEqual(session.snapshot().results.items.length, 1);
		assert.strictEqual(source.calls("getTrace").length, 1);
	});

	it("keeps a loaded trace when a background reload fails, and reports a first load that fails", async () => {
		const source = makeSource();
		const { session } = await open(`/traces/${traceId}`, { source });
		source.replace("getTrace", () => Promise.reject(storeUnavailable));

		await vi.advanceTimersByTimeAsync(12_000);
		assert.isAbove(source.calls("getTrace").length, 1);
		assert.strictEqual(session.snapshot().trace?.status, "loaded");

		session.dispatch({ type: "trace-selected", traceId: otherTraceId });
		await settle();
		assert.deepStrictEqual(session.snapshot().trace, {
			status: "failed",
			message: "Query unavailable: The Store is busy.",
		});
	});

	it("tells stale results from an unavailable Store and an invalid query, then recovers", async () => {
		const source = makeSource();
		source.replace("searchTraces", () => Promise.reject(storeUnavailable));
		const { session } = await open("/traces?paused=1", { source });
		const refreshed = async () => {
			session.refresh();
			await settle();
			const { error, phase, results } = session.snapshot();
			return [phase, error, results.items.length];
		};
		assert.strictEqual(session.snapshot().phase, "unavailable");

		source.replace("searchTraces", async () => page([traceSummary]));
		assert.deepStrictEqual(await refreshed(), ["ready", "", 1]);
		source.replace("searchTraces", () => Promise.reject(storeUnavailable));
		assert.deepStrictEqual(await refreshed(), ["stale", "Query unavailable: The Store is busy.", 1]);
		source.replace("searchTraces", () => Promise.reject({ code: "invalid_query", message: "Bad range." }));
		assert.deepStrictEqual(await refreshed(), ["invalid", "Invalid bounded query: Bad range.", 1]);
		source.replace("searchTraces", async () => page([traceSummary]));
		assert.deepStrictEqual(await refreshed(), ["ready", "", 1]);
	});

	it("replaces the address for its own changes and adds history for the reader's", async () => {
		const { host, session } = await open("/traces");
		await vi.advanceTimersByTimeAsync(refreshIntervalMs * 2);
		assert.strictEqual(host.entries.length, 1);

		session.dispatch({ type: "trace-selected", traceId });
		await settle();
		assert.strictEqual(host.entries.length, 2);
		session.dispatch({ type: "log-selected", log: logSummary });
		session.dispatch({ type: "span-selected", traceId, spanId: childSpanId });
		assert.strictEqual(host.entries.length, 4);
		assert.isFalse(host.url().searchParams.has("log"));

		host.back();
		await settle();
		const { log, workspace } = session.snapshot();
		assert.strictEqual(workspace.selectedSpanId, spanId);
		assert.strictEqual(log?.status === "loaded" && log.detail.id, logId);
	});

	it("adds no history when an action changes nothing", async () => {
		const { host, session } = await open("/logs?paused=1");
		session.dispatch({ type: "trace-logs-opened" });
		assert.strictEqual(host.entries.length, 1);
	});

	it("keeps working when the host refuses to change the address", async () => {
		const { host, session, source } = await open("/traces");
		host.navigate = () => {
			throw new Error("Too many history changes");
		};
		session.dispatch({ type: "trace-selected", traceId });
		await settle();
		assert.strictEqual(session.snapshot().trace?.status, "loaded");

		const searches = source.calls("searchTraces").length;
		await vi.advanceTimersByTimeAsync(refreshIntervalMs);
		assert.strictEqual(source.calls("searchTraces").length, searches + 1);
		assert.deepStrictEqual([session.snapshot().phase, session.snapshot().error], ["ready", ""]);
	});

	it("stays ready during a background refresh and never loads the open trace twice at once", async () => {
		const source = makeSource();
		source.replace("getTrace", () => new Promise(() => {}));
		const { session } = await open(`/traces/${traceId}`, { source });
		await vi.advanceTimersByTimeAsync(refreshIntervalMs * 6);
		assert.strictEqual(source.calls("getTrace").length, 1);

		source.replace("searchTraces", () => new Promise(() => {}));
		session.refresh();
		assert.strictEqual(session.snapshot().phase, "ready");
	});

	it("starts a newly opened signal empty but shows the previous list at once when going back", async () => {
		const source = makeSource();
		const { host, session } = await open("/traces?paused=1", { source });
		session.dispatch({ type: "signal-changed", signal: "logs" });
		const opened = session.snapshot();
		assert.deepStrictEqual(opened.results, { signal: "logs", items: [], truncated: false });
		assert.strictEqual(opened.phase, "reconnecting");
		await settle();
		assert.strictEqual(session.snapshot().phase, "ready");

		source.replace("searchTraces", () => new Promise(() => {}));
		host.back();
		assert.deepStrictEqual(session.snapshot().results, {
			signal: "traces",
			items: [traceSummary],
			truncated: false,
		});
	});

	it("lists exactly the logs correlated with a span instead of searching", async () => {
		const { session, source } = await open(`/traces/${traceId}?paused=1&span=${spanId}`);
		session.dispatch({ type: "span-logs-opened" });
		await settle();

		assert.strictEqual(source.calls("searchLogs").length, 0);
		assert.deepStrictEqual(source.calls("listCorrelatedLogs").at(-1)?.arguments, [traceId, spanId]);
		assert.strictEqual(session.snapshot().results.items.length, 1);
	});

	it("closes a trace that left complete results but keeps one hidden by truncation", async () => {
		const source = makeSource();
		const { host, session } = await open(`/traces/${traceId}?log=${logId}`, { source });
		source.replace("searchTraces", async () => ({ ...page([]), truncated: true }));
		await vi.advanceTimersByTimeAsync(refreshIntervalMs);
		assert.strictEqual(session.snapshot().trace?.status, "loaded");

		source.replace("searchTraces", async () => page([]));
		await vi.advanceTimersByTimeAsync(refreshIntervalMs);
		const { log, trace, workspace } = session.snapshot();
		assert.deepStrictEqual([trace, log, workspace.selectedTraceId], [undefined, undefined, undefined]);
		assert.strictEqual(host.url().pathname, "/traces");
	});

	it("reports a failed connection and connects again on refresh", async () => {
		const source = makeSource();
		let reachable = false;
		const { session } = await open("/traces", {
			connect: async () => {
				if (!reachable) throw new Error("No Daemon");
				return source.dataSource;
			},
		});
		const failed = session.snapshot();
		assert.deepStrictEqual([failed.phase, failed.error], ["unavailable", "Workspace request failed: No Daemon"]);

		reachable = true;
		vi.setSystemTime(Date.now() + 60 * 60_000);
		session.refresh();
		await settle();
		assert.strictEqual(source.calls("searchTraces").length, 1);
		const recovered = session.snapshot();
		assert.deepStrictEqual([recovered.phase, recovered.error, recovered.results.items.length], ["ready", "", 1]);
		assert.strictEqual(
			recovered.workspace.traceQuery.toNs - failed.workspace.traceQuery.toNs,
			60n * 60_000_000_000n,
		);
	});

	it("connects once when stopped and started again before the connection is ready", async () => {
		const source = makeSource();
		const connections: Array<() => void> = [];
		const { session } = await open(`/traces/${traceId}`, {
			connect: () => new Promise((resolve) => connections.push(() => resolve(source.dataSource))),
		});
		stop();
		stop = session.start();
		stop();
		assert.strictEqual(connections.length, 1);
		connections[0]?.();
		await settle();
		assert.strictEqual(source.calls("searchTraces").length, 0);

		stop = session.start();
		await settle();
		assert.strictEqual(connections.length, 1);
		assert.strictEqual(source.calls("searchTraces").length, 1);
		assert.strictEqual(source.calls("getTrace").length, 1);
		assert.strictEqual(session.snapshot().phase, "ready");
	});

	it("goes quiet when stopped and resumes when started again", async () => {
		const source = makeSource();
		source.replace("searchTraces", () => new Promise(() => {}));
		const { host, session } = await open("/traces", { source });
		stop();
		const calls = () => source.calls("searchTraces");
		assert.isTrue(calls().every((call) => call.signal?.aborted));

		const stoppedAt = calls().length;
		await vi.advanceTimersByTimeAsync(refreshIntervalMs * 5);
		host.setVisible(true);
		assert.strictEqual(calls().length, stoppedAt);

		source.replace("searchTraces", async () => page([traceSummary]));
		stop = session.start();
		await settle();
		assert.strictEqual(session.snapshot().phase, "ready");
	});

	it("tells subscribers once per change and keeps the snapshot stable in between", async () => {
		const { session } = await open("/traces?paused=1");
		let notifications = 0;
		const unsubscribe = session.subscribe(() => {
			notifications += 1;
		});
		const before = session.snapshot();
		assert.strictEqual(session.snapshot(), before);

		session.dispatch({ type: "trace-selected", traceId });
		assert.strictEqual(notifications, 1);
		assert.strictEqual(session.snapshot().trace?.status, "loading");
		await settle();
		assert.strictEqual(notifications, 2);
		assert.strictEqual(session.snapshot().trace?.status, "loaded");

		unsubscribe();
		session.dispatch({ type: "detail-closed", detail: "trace" });
		assert.strictEqual(notifications, 2);
	});
});

const storeUnavailable = { code: "store_unavailable", message: "The Store is busy." };

const settle = () => vi.advanceTimersByTimeAsync(0);

const page = <A>(items: ReadonlyArray<A>): Page<A> => ({
	items,
	bounds: { fromNs: workspaceScenario.startNs, toNs: workspaceScenario.endNs, limit: 100 },
	truncated: false,
});

const resultNames = (results: { readonly items: ReadonlyArray<object> }) =>
	results.items.map((item) => ("rootOperation" in item ? item.rootOperation : undefined)).join();

type Source = ReturnType<typeof makeSource>;

/** An in-memory adapter for the data source seam that records calls and lets a test replace any reply. */
const makeSource = () => {
	const recorded: Array<{
		readonly method: keyof WorkspaceDataSource;
		readonly arguments: ReadonlyArray<unknown>;
		readonly signal: AbortSignal | undefined;
	}> = [];
	const replies: WorkspaceDataSource = {
		searchTraces: async () => page([traceSummary]),
		searchLogs: async () => page([logSummary]),
		getTrace: async (id) => ({ ...traceDetail, traceId: id }),
		getLog: async () => logDetail,
		listCorrelatedLogs: async () => page([logSummary]),
		listServices: async () => page([workspaceScenario.serviceSummary]),
	};
	const record = <M extends keyof WorkspaceDataSource>(method: M): WorkspaceDataSource[M] =>
		((...values: ReadonlyArray<unknown>) => {
			const options = values.at(-1) as { readonly signal?: AbortSignal } | undefined;
			recorded.push({ method, arguments: values.slice(0, -1), signal: options?.signal });
			return (replies[method] as (...values: ReadonlyArray<unknown>) => unknown)(...values);
		}) as WorkspaceDataSource[M];
	return {
		dataSource: {
			searchTraces: record("searchTraces"),
			searchLogs: record("searchLogs"),
			getTrace: record("getTrace"),
			getLog: record("getLog"),
			listCorrelatedLogs: record("listCorrelatedLogs"),
			listServices: record("listServices"),
		} satisfies WorkspaceDataSource,
		calls: (method: keyof WorkspaceDataSource) => recorded.filter((call) => call.method === method),
		replace: <M extends keyof WorkspaceDataSource>(method: M, reply: WorkspaceDataSource[M]) => {
			Object.assign(replies, { [method]: reply });
		},
	};
};

/** An in-memory adapter for the host seam with browser-like history. */
const makeHost = (path: string) => {
	const entries = [new URL(path, "http://127.0.0.1:4318")];
	const navigated = new Set<() => void>();
	const visibilityChanged = new Set<() => void>();
	const listenTo = (listeners: Set<() => void>) => (listener: () => void) => {
		listeners.add(listener);
		return () => {
			listeners.delete(listener);
		};
	};
	let visible = true;
	const url = () => entries.at(-1) ?? new URL("http://127.0.0.1:4318");
	return {
		entries,
		url,
		navigate: (next, mode) => {
			if (mode === "replace") entries.pop();
			entries.push(new URL(next, "http://127.0.0.1:4318"));
		},
		onNavigated: listenTo(navigated),
		isVisible: () => visible,
		onVisibilityChanged: listenTo(visibilityChanged),
		back: () => {
			entries.pop();
			for (const listener of navigated) listener();
		},
		setVisible: (next: boolean) => {
			visible = next;
			for (const listener of visibilityChanged) listener();
		},
	} satisfies WorkspaceHost & Record<string, unknown>;
};
