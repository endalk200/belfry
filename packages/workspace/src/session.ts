import type { ServiceSummary } from "@belfry/query-api";
import type { LogDetail, LogSummary, TraceDetail, TraceSummary } from "@belfry/telemetry";

import type { WorkspaceDataSource } from "./data-source.js";
import { presentWorkspaceError } from "./format.js";
import {
	advanceWorkspaceTimeRange,
	initialWorkspaceState,
	transitionWorkspace,
	type WorkspaceAction,
	type WorkspaceState,
} from "./model.js";
import { workspaceFromUrl, workspaceToUrl } from "./url.js";

export type WorkspacePhase = "loading" | "ready" | "stale" | "invalid" | "reconnecting" | "unavailable";

type TraceResults = {
	readonly signal: "traces";
	readonly items: ReadonlyArray<TraceSummary>;
	readonly truncated: boolean;
};
type LogResults = {
	readonly signal: "logs";
	readonly items: ReadonlyArray<LogSummary>;
	readonly truncated: boolean;
};
export type WorkspaceResults = TraceResults | LogResults;

/** The record behind the current selection. A background refresh keeps the loaded record until it succeeds. */
export type WorkspaceSelection<A> =
	| { readonly status: "loading" }
	| { readonly status: "failed"; readonly message: string }
	| ({ readonly status: "loaded" } & A);

export type WorkspaceSnapshot = {
	readonly workspace: WorkspaceState;
	readonly phase: WorkspacePhase;
	/** Explains the last failed refresh. Empty once a refresh succeeds. */
	readonly error: string;
	readonly services: ReadonlyArray<ServiceSummary>;
	/** Whether Belfry has no telemetry at all, as opposed to none in the current range. */
	readonly storeEmpty: boolean;
	readonly results: WorkspaceResults;
	readonly trace?:
		| WorkspaceSelection<{
				readonly detail: TraceDetail;
				readonly logs: ReadonlyArray<LogSummary>;
				readonly logsTruncated: boolean;
		  }>
		| undefined;
	readonly log?: WorkspaceSelection<{ readonly detail: LogDetail }> | undefined;
};

/** Where the Workspace is shown: its address, navigation, and whether anyone can see it. */
export type WorkspaceHost = {
	readonly url: () => URL;
	readonly navigate: (url: string, mode: "push" | "replace") => void;
	/** Reports back and forward navigation, not calls to `navigate`. */
	readonly onNavigated: (listener: () => void) => () => void;
	readonly isVisible: () => boolean;
	readonly onVisibilityChanged: (listener: () => void) => () => void;
};

export type WorkspaceSessionOptions = {
	readonly host: WorkspaceHost;
	readonly connect: () => Promise<WorkspaceDataSource>;
	readonly refreshIntervalMs?: number | undefined;
	readonly defaultRangeMinutes?: number | undefined;
	readonly maxResults?: number | undefined;
	readonly maxLookbackMinutes?: number | undefined;
};

export type WorkspaceSession = {
	/** Connects and keeps the Workspace live until the returned function is called. It can start again afterwards. */
	readonly start: () => () => void;
	readonly dispatch: (action: WorkspaceAction) => void;
	/** Refreshes now, moving a live range up to the present. Reconnects if the first connection failed. */
	readonly refresh: () => void;
	/** Returns the same object until something changes. */
	readonly snapshot: () => WorkspaceSnapshot;
	readonly subscribe: (listener: () => void) => () => void;
};

const minimumRefreshIntervalMs = 750;
const backgroundReloadMs = 10_000;

export const makeWorkspaceSession = ({
	host,
	connect,
	refreshIntervalMs = 2_000,
	defaultRangeMinutes = 15,
	maxResults = 500,
	maxLookbackMinutes = 10_080,
}: WorkspaceSessionOptions): WorkspaceSession => {
	const fallback = initialWorkspaceState(undefined, defaultRangeMinutes, maxResults);
	const maxLookbackNs = BigInt(maxLookbackMinutes) * 60_000_000_000n;
	const restore = () => workspaceFromUrl(host.url(), fallback, { maxLookbackNs });

	const listeners = new Set<() => void>();
	// Each signal keeps its results, so going back shows the previous list while it refreshes.
	const results: { traces: TraceResults; logs: LogResults } = { traces: noTraces, logs: noLogs };
	const servicesLoaded = { rangeKey: "", at: 0 };
	let dataSource: WorkspaceDataSource | undefined;
	let connecting = false;
	let running = false;
	let resultsRequest: AbortController | undefined;
	let traceRequest: AbortController | undefined;
	let logRequest: AbortController | undefined;
	let traceLoadedAt = 0;
	/** Unknown until the retained history has been checked. */
	let telemetryReceived: boolean | undefined;

	const restored = restore();
	let current: WorkspaceSnapshot = {
		workspace: restored,
		phase: "loading",
		error: "",
		services: [],
		storeEmpty: false,
		results: results[restored.signal],
		trace: activeTraceId(restored) === undefined ? undefined : { status: "loading" },
		log: restored.selectedLogId === undefined ? undefined : { status: "loading" },
	};
	// Changes collect in `current`. Listeners see them together once an entry point publishes.
	let published = current;
	const update = (changes: Partial<WorkspaceSnapshot>) => {
		current = { ...current, ...changes };
	};
	const publish = () => {
		if (published === current) return;
		published = current;
		for (const listener of listeners) listener();
	};

	/** Moves to a new state and requests whatever it needs that the previous state did not. */
	const enter = (next: WorkspaceState) => {
		const previous = current.workspace;
		update({ workspace: next, results: results[next.signal] });
		if (dataSource !== undefined && next.signal !== previous.signal && results[next.signal].items.length === 0) {
			update({ phase: "reconnecting" });
		}
		if (queryKey(next) !== queryKey(previous)) void loadResults();
		if (activeTraceId(next) !== activeTraceId(previous)) selectTrace();
		if (next.selectedLogId !== previous.selectedLogId) void loadLog();
	};

	const showAddress = (mode: "push" | "replace") => {
		try {
			host.navigate(workspaceToUrl(current.workspace), mode);
		} catch {
			// Browsers may refuse frequent history changes. An outdated address must not stop the Workspace.
		}
	};

	const navigate = (next: WorkspaceState, mode: "push" | "replace") => {
		if (next === current.workspace) return;
		if (next.signal !== current.workspace.signal) {
			if (next.signal === "traces") results.traces = noTraces;
			else results.logs = noLogs;
		}
		enter(next);
		showAddress(mode);
	};

	const loadResults = async (): Promise<void> => {
		if (dataSource === undefined) return;
		resultsRequest?.abort();
		const request = new AbortController();
		resultsRequest = request;
		if (current.phase !== "ready" && current.phase !== "stale") update({ phase: "reconnecting" });
		const { workspace } = current;
		const { signal } = request;
		const query = workspace.signal === "traces" ? workspace.traceQuery : workspace.logQuery;
		const rangeKey = workspace.refreshPaused
			? `${query.fromNs}:${query.toNs}`
			: (query.toNs - query.fromNs).toString();
		const servicesDue =
			servicesLoaded.rangeKey !== rangeKey || Date.now() - servicesLoaded.at >= backgroundReloadMs;
		try {
			const [services, loaded] = await Promise.all([
				servicesDue ? dataSource.listServices(query.fromNs, query.toNs, { signal }) : undefined,
				searchResults(dataSource, workspace, signal),
			]);
			if (signal.aborted) return;
			if (services !== undefined) {
				servicesLoaded.rangeKey = rangeKey;
				servicesLoaded.at = Date.now();
				if (services.items.length > 0) telemetryReceived = true;
				else if (!telemetryReceived) telemetryReceived = await holdsTelemetry(dataSource, signal);
				if (signal.aborted) return;
				update({ services: services.items, storeEmpty: telemetryReceived === false });
			}
			if (loaded.signal === "traces") results.traces = loaded;
			else results.logs = loaded;
			update({ results: loaded, error: "", phase: "ready" });
			navigate(
				transitionWorkspace(current.workspace, {
					type: "results-refreshed",
					signal: loaded.signal,
					ids: resultIds(loaded),
					truncated: loaded.truncated,
				}),
				"replace",
			);
			if (loaded.signal === "traces") refreshTrace(loaded.items);
		} catch (error) {
			if (signal.aborted) return;
			const { kind, message } = presentWorkspaceError(error);
			const hasResults = current.results.items.length > 0;
			update({
				error: message,
				phase: kind === "invalid-query" ? "invalid" : hasResults ? "stale" : "unavailable",
			});
		}
		publish();
	};

	/** Leaves the answer as it was when the check fails, so that the next refresh asks again. */
	const holdsTelemetry = async (source: WorkspaceDataSource, signal: AbortSignal): Promise<boolean | undefined> => {
		const nowNs = BigInt(Date.now()) * 1_000_000n;
		try {
			return (await source.listServices(nowNs - maxLookbackNs, nowNs, { signal })).items.length > 0;
		} catch {
			return telemetryReceived;
		}
	};

	const selectTrace = () => {
		traceRequest?.abort();
		traceRequest = undefined;
		traceLoadedAt = 0;
		const traceId = activeTraceId(current.workspace);
		update({ trace: traceId === undefined ? undefined : { status: "loading" } });
		if (traceId !== undefined) void loadTrace(traceId);
	};

	/** Reloads the open trace when its detail no longer matches the list, or often enough to pick up late logs. */
	const refreshTrace = (listed: ReadonlyArray<TraceSummary>) => {
		const { trace } = current;
		const traceId = activeTraceId(current.workspace);
		if (traceId === undefined || traceRequest !== undefined) return;
		const summary = listed.find((item) => item.traceId === traceId);
		const outdated = summary !== undefined && trace?.status === "loaded" && !describes(summary, trace.detail);
		if (outdated || Date.now() - traceLoadedAt >= backgroundReloadMs) void loadTrace(traceId);
	};

	const loadTrace = async (traceId: string): Promise<void> => {
		if (dataSource === undefined) return;
		const request = new AbortController();
		traceRequest = request;
		const { signal } = request;
		try {
			const [detail, logs] = await Promise.all([
				dataSource.getTrace(traceId, { signal }),
				dataSource.listCorrelatedLogs(traceId, undefined, { signal }),
			]);
			if (signal.aborted) return;
			traceLoadedAt = Date.now();
			update({ trace: { status: "loaded", detail, logs: logs.items, logsTruncated: logs.truncated } });
			navigate(transitionWorkspace(current.workspace, { type: "trace-detail-loaded", trace: detail }), "replace");
		} catch (error) {
			if (signal.aborted) return;
			// A failed background refresh stays quiet; the loaded detail is still useful.
			if (current.trace?.status === "loading") {
				update({ trace: { status: "failed", message: presentWorkspaceError(error).message } });
			}
		} finally {
			if (traceRequest === request) traceRequest = undefined;
		}
		publish();
	};

	const loadLog = async (): Promise<void> => {
		logRequest?.abort();
		const logId = current.workspace.selectedLogId;
		update({ log: logId === undefined ? undefined : { status: "loading" } });
		if (logId === undefined || dataSource === undefined) return;
		const request = new AbortController();
		logRequest = request;
		try {
			const detail = await dataSource.getLog(logId, { signal: request.signal });
			if (request.signal.aborted) return;
			update({ log: { status: "loaded", detail } });
		} catch (error) {
			if (request.signal.aborted) return;
			update({ log: { status: "failed", message: presentWorkspaceError(error).message } });
		}
		publish();
	};

	const loadEverything = () => {
		void loadResults();
		selectTrace();
		void loadLog();
	};

	const open = async (): Promise<void> => {
		if (connecting) return;
		connecting = true;
		if (current.phase === "unavailable") update({ phase: "reconnecting" });
		try {
			dataSource = await connect();
			if (running) loadEverything();
		} catch (error) {
			update({ error: presentWorkspaceError(error).message, phase: "unavailable" });
		} finally {
			connecting = false;
		}
		publish();
	};

	const refresh = () => {
		const previous = current.workspace;
		navigate(advanceWorkspaceTimeRange(previous, BigInt(Date.now()) * 1_000_000n), "replace");
		if (dataSource === undefined) void open();
		// Entering a different range already refreshed.
		else if (queryKey(current.workspace) === queryKey(previous)) void loadResults();
		publish();
	};

	const refreshIfLive = () => {
		if (dataSource !== undefined && !current.workspace.refreshPaused && host.isVisible()) refresh();
	};

	return {
		start: () => {
			running = true;
			showAddress("replace");
			const stopListening = [
				host.onNavigated(() => {
					enter(restore());
					publish();
				}),
				host.onVisibilityChanged(refreshIfLive),
			];
			const timer = setInterval(refreshIfLive, Math.max(minimumRefreshIntervalMs, refreshIntervalMs));
			if (dataSource === undefined) void open();
			else loadEverything();
			publish();
			return () => {
				running = false;
				clearInterval(timer);
				for (const stop of stopListening) stop();
				resultsRequest?.abort();
				traceRequest?.abort();
				logRequest?.abort();
			};
		},
		dispatch: (action) => {
			navigate(transitionWorkspace(current.workspace, action), "push");
			publish();
		},
		refresh,
		snapshot: () => published,
		subscribe: (listener) => {
			listeners.add(listener);
			return () => {
				listeners.delete(listener);
			};
		},
	};
};

const noTraces: TraceResults = { signal: "traces", items: [], truncated: false };
const noLogs: LogResults = { signal: "logs", items: [], truncated: false };

/** The trace pane is open only while traces are shown; a trace selection is remembered behind the logs. */
const activeTraceId = (workspace: WorkspaceState): string | undefined =>
	workspace.signal === "traces" ? workspace.selectedTraceId : undefined;

const searchResults = async (
	dataSource: WorkspaceDataSource,
	workspace: WorkspaceState,
	signal: AbortSignal,
): Promise<WorkspaceResults> => {
	if (workspace.signal === "traces") {
		const { items, truncated } = await dataSource.searchTraces(workspace.traceQuery, { signal });
		return { signal: "traces", items, truncated };
	}
	const { logCorrelation, logQuery } = workspace;
	const { items, truncated } =
		logCorrelation === undefined
			? await dataSource.searchLogs(logQuery, { signal })
			: await dataSource.listCorrelatedLogs(logCorrelation.traceId, logCorrelation.spanId, { signal });
	return { signal: "logs", items, truncated };
};

const resultIds = (results: WorkspaceResults): ReadonlyArray<string> =>
	results.signal === "traces" ? results.items.map((item) => item.traceId) : results.items.map((item) => item.id);

/** A trace detail repeats every field of its summary. */
const describes = (summary: TraceSummary, detail: TraceDetail): boolean =>
	(Object.keys(summary) as ReadonlyArray<keyof TraceSummary>).every(
		(key) => stableKey(summary[key]) === stableKey(detail[key]),
	);

const queryKey = ({ signal, traceQuery, logQuery, logCorrelation }: WorkspaceState): string =>
	stableKey({ signal, query: signal === "traces" ? traceQuery : logQuery, logCorrelation });

const stableKey = (value: unknown): string =>
	JSON.stringify(value, (_key, item) => (typeof item === "bigint" ? item.toString() : item));
