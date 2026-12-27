import type { ServiceIdentity } from "@belfry/telemetry";
import type { WorkspaceSession } from "@belfry/workspace";
import { type CSSProperties, useEffect, useState, useSyncExternalStore } from "react";

import { LogDetailView } from "./details.js";
import { EmptyResults, Results } from "./lists.js";
import { useSplitPane } from "./split-pane.js";
import { WorkspaceToolbar } from "./toolbar.js";
import { TraceDetailView } from "./trace.js";

export type TelemetryWorkbenchProps = {
	readonly session: WorkspaceSession;
	readonly endpoint: string;
	readonly maxRangeMinutes: number;
};

export function TelemetryWorkbench({ session, endpoint, maxRangeMinutes }: TelemetryWorkbenchProps) {
	const { error, log, phase, results, services, storeEmpty, trace, workspace } = useSyncExternalStore(
		session.subscribe,
		session.snapshot,
	);
	const { dispatch, refresh } = session;
	const [notice, setNotice] = useState("");
	const split = useSplitPane();

	useEffect(() => session.start(), [session]);

	useEffect(() => {
		const handleShortcut = (event: KeyboardEvent) => {
			const target = event.target;
			if (
				event.metaKey ||
				event.ctrlKey ||
				event.altKey ||
				target instanceof HTMLInputElement ||
				target instanceof HTMLSelectElement ||
				target instanceof HTMLTextAreaElement ||
				(target instanceof HTMLElement && target.isContentEditable)
			)
				return;
			if (event.key === "/") {
				event.preventDefault();
				document.getElementById("telemetry-search")?.focus();
			} else if (event.key === "r") {
				refresh();
			} else if (event.key === "p") {
				dispatch({ type: "refresh-pause-toggled" });
			} else if (event.key === "Escape") {
				const current = session.snapshot().workspace;
				if (current.selectedLogId !== undefined) {
					dispatch({ type: "detail-closed", detail: "log" });
				} else if (current.signal === "traces" && current.selectedTraceId !== undefined) {
					dispatch({ type: "detail-closed", detail: "trace" });
				}
			}
		};
		window.addEventListener("keydown", handleShortcut);
		return () => window.removeEventListener("keydown", handleShortcut);
	}, [dispatch, refresh, session]);

	useEffect(() => {
		if (!notice) return;
		const timer = window.setTimeout(() => setNotice(""), 3500);
		return () => window.clearTimeout(timer);
	}, [notice]);

	const clearFilters = () => dispatch({ type: "filters-cleared" });
	const changeRange = (minutes: number) => {
		const toNs = BigInt(Date.now()) * 1_000_000n;
		dispatch({
			type: "live-range-changed",
			toNs,
			durationNs: BigInt(minutes) * 60_000_000_000n,
		});
	};
	const changeSort = (value: string) => {
		if (workspace.signal === "traces" && (value === "newest" || value === "oldest" || value === "slowest")) {
			dispatch({ type: "trace-query-changed", query: { sort: value } });
		} else if (workspace.signal === "logs" && (value === "newest" || value === "oldest")) {
			dispatch({ type: "log-query-changed", query: { sort: value } });
		}
	};
	const changeSearch = (value: string | undefined) => {
		dispatch(
			workspace.signal === "traces"
				? { type: "trace-query-changed", query: { text: value } }
				: { type: "log-query-changed", query: { text: value } },
		);
	};
	const closeLog = () => dispatch({ type: "detail-closed", detail: "log" });
	const closeTrace = () => dispatch({ type: "detail-closed", detail: "trace" });

	const showingDetail = trace !== undefined || log !== undefined;
	const hasResults = results.items.length > 0;
	const logInspector =
		log === undefined ? null : log.status === "loaded" ? (
			<LogDetailView
				key={log.detail.id}
				log={log.detail}
				onAction={dispatch}
				onClose={closeLog}
				onNotice={setNotice}
				results={results.signal === "logs" ? results.items : []}
				inTrace={trace !== undefined}
			/>
		) : (
			<PendingDetail kind="log" error={log.status === "failed" ? log.message : ""} onClose={closeLog} />
		);

	return (
		<div className="app-shell">
			<WorkspaceToolbar
				workspace={workspace}
				services={services}
				phase={phase}
				maxRangeMinutes={maxRangeMinutes}
				onSignal={(signal) => {
					if (signal !== workspace.signal) dispatch({ type: "signal-changed", signal });
				}}
				onSearch={changeSearch}
				onSort={changeSort}
				onTraceQuery={(query) => dispatch({ type: "trace-query-changed", query })}
				onLogQuery={(query) => dispatch({ type: "log-query-changed", query })}
				onServices={(selected: ReadonlyArray<ServiceIdentity>) =>
					dispatch({ type: "service-filter-changed", services: selected })
				}
				onRange={changeRange}
				onPause={() => dispatch({ type: "refresh-pause-toggled" })}
				onRefresh={refresh}
				onClear={clearFilters}
			/>

			{error && (hasResults || showingDetail) && (
				<p className="query-warning" role="alert">
					{error}
					{hasResults ? " Showing previous results." : ""}
				</p>
			)}
			<main
				ref={split.containerRef}
				className={`workbench-body ${workspace.signal}${showingDetail ? " has-detail" : ""}${split.dragging ? " dragging" : ""}`}
				style={{ "--list-fraction": `${(split.fraction * 100).toFixed(2)}%` } as CSSProperties}
			>
				<section className="list-pane" aria-label="Results">
					{!hasResults && (phase === "invalid" || phase === "unavailable") && (
						<div className="empty-state" role="alert">
							<h2>{phase === "invalid" ? "Check your filters" : "Couldn’t load telemetry"}</h2>
							{!showingDetail && <p>{error}</p>}
							<button
								className="action"
								type="button"
								onClick={phase === "invalid" ? clearFilters : refresh}
							>
								{phase === "invalid" ? "Clear filters" : "Retry"}
							</button>
						</div>
					)}
					{!hasResults && phase === "ready" ? (
						<EmptyResults
							workspace={workspace}
							endpoint={endpoint}
							storeEmpty={storeEmpty}
							onRange={changeRange}
							maxRangeMinutes={maxRangeMinutes}
							onClear={clearFilters}
						/>
					) : null}
					{hasResults && (
						<Results
							key={workspace.signal}
							items={results.items}
							workspace={workspace}
							onAction={dispatch}
							truncated={results.truncated}
						/>
					)}
					{(phase === "loading" || phase === "reconnecting") && !hasResults ? (
						<LoadingPanel label="Loading telemetry…" />
					) : null}
				</section>

				{showingDetail && (
					<>
						<div
							className={split.dragging ? "pane-divider dragging" : "pane-divider"}
							{...split.separatorProps}
						/>

						<section
							className="detail-pane"
							aria-label="Detail"
							key={trace ? workspace.selectedTraceId : workspace.selectedLogId}
						>
							{trace === undefined ? (
								logInspector
							) : trace.status === "loaded" ? (
								<TraceDetailView
									key={trace.detail.traceId}
									trace={trace.detail}
									logs={trace.logs}
									logsTruncated={trace.logsTruncated}
									logInspector={logInspector}
									workspace={workspace}
									onAction={dispatch}
									onClose={closeTrace}
									onNotice={setNotice}
								/>
							) : (
								<PendingDetail
									kind="trace"
									error={trace.status === "failed" ? trace.message : ""}
									onClose={closeTrace}
								/>
							)}
						</section>
					</>
				)}
			</main>

			<footer className="status-bar">
				<span className="shortcut-hints">
					<kbd>/</kbd> search · <kbd>r</kbd> refresh · <kbd>p</kbd> pause · <kbd>Esc</kbd> close detail
				</span>
				<span className="endpoint" title={endpoint}>
					OTLP {endpoint}
				</span>
				<a href="/openapi.json">OpenAPI</a>
			</footer>
			<div className="notice" aria-live="polite" aria-atomic="true">
				{notice}
			</div>
		</div>
	);
}

function PendingDetail({ kind, error, onClose }: { kind: string; error: string; onClose: () => void }) {
	return (
		<div className="empty-state">
			{error ? <p role="alert">{error}</p> : <LoadingPanel label={`Loading ${kind}…`} />}
			<button type="button" className="action" onClick={onClose}>
				Close {kind}
			</button>
		</div>
	);
}

const LoadingPanel = ({ label }: { readonly label: string }) => (
	<div className="loading-panel" role="status">
		<span className="spinner" aria-hidden="true" />
		{label}
	</div>
);
