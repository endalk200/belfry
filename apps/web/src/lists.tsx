import { formatNanoseconds, formatService, type WorkspaceAction, type WorkspaceState } from "@belfry/workspace";
import { ChevronRight, CircleAlert, RadioTower, SearchX } from "lucide-react";
import { useMemo, useRef } from "react";
import { countAdvancedFilters } from "./advanced-filters.js";
import { describeResult, localTime, type Result, ServiceName, Severity, Timestamp } from "./telemetry.js";
import { useVirtualWindow } from "./virtual-list.js";

type ResultsProps = {
	items: readonly Result[];
	workspace: WorkspaceState;
	onAction: (action: WorkspaceAction) => void;
	truncated: boolean;
};

export function Results({ items, workspace, onAction, truncated }: ResultsProps) {
	const traces = workspace.signal === "traces";
	const selected = traces ? workspace.selectedTraceId : workspace.selectedLogId;
	const errorsOnly = traces ? workspace.traceQuery.status === "error" : workspace.logQuery.minimumSeverity === 17;
	const rows = useMemo(() => items.map(describeResult), [items]);
	const errors = rows.filter((row) => row.error).length;
	const errorCount = `${errors} ${errors === 1 ? "error" : "errors"}`;
	const filterLabel = traces ? "Toggle errors only" : "Filter by severity number ≥ 17";
	const toggleErrors = () =>
		onAction(
			traces
				? { type: "trace-query-changed", query: { status: errorsOnly ? undefined : "error" } }
				: {
						type: "log-query-changed",
						query: { minimumSeverity: errorsOnly ? undefined : 17, maximumSeverity: undefined },
					},
		);
	const sort = traces ? workspace.traceQuery.sort : workspace.logQuery.sort;
	const toggleTime = () => {
		const query = { sort: sort === "newest" ? ("oldest" as const) : ("newest" as const) };
		onAction(traces ? { type: "trace-query-changed", query } : { type: "log-query-changed", query });
	};
	const compact = selected !== undefined;
	const height = compact ? 68 : 46;
	const scroll = useRef<HTMLDivElement>(null);
	const index = rows.findIndex((row) => row.id === selected);
	const window = useVirtualWindow(scroll, items.length, height, {
		selectedId: selected,
		selectedIndex: index,
		headerHeight: compact ? 0 : 38,
	});
	const longest = Math.max(1, ...rows.map((row) => row.latency));
	return (
		<>
			<header className="results-header">
				<h2>{traces ? "Traces" : "Logs"}</h2>
				<span
					className="count"
					title={truncated ? "More results available. Narrow your filters." : "Loaded results"}
				>
					{items.length}
					{truncated ? "+" : ""}
				</span>
				{!traces && <span className="log-error-count">{errorCount}</span>}
				<button
					type="button"
					className="errors-only"
					onClick={toggleErrors}
					aria-pressed={errorsOnly}
					title={traces ? filterLabel : `${filterLabel}. Excludes logs with text-only severity.`}
					aria-label={traces ? undefined : filterLabel}
				>
					<CircleAlert />
					{traces ? errorCount : "Level ≥ 17"}
				</button>
			</header>
			<ActivityChart items={rows} selected={selected} />
			<div className="results-scroll" ref={scroll}>
				<table
					className={`results-table ${workspace.signal}`}
					aria-label={traces ? "Trace results" : "Log results"}
					aria-rowcount={items.length}
				>
					{!compact && (
						<thead>
							<tr>
								<th
									scope="col"
									className="time-cell"
									aria-sort={
										sort === "newest" ? "descending" : sort === "oldest" ? "ascending" : "none"
									}
								>
									<button type="button" onClick={toggleTime}>
										Time {sort === "newest" ? "↓" : sort === "oldest" ? "↑" : ""}
									</button>
								</th>
								<th scope="col">{traces ? "Status" : "Level"}</th>
								<th scope="col">{traces ? "Operation" : "Message"}</th>
								<th className="service-cell" scope="col">
									{traces ? "Services" : "Service"}
								</th>
								{traces && (
									<>
										<th className="span-cell" scope="col">
											Spans
										</th>
										<th scope="col" aria-sort={sort === "slowest" ? "descending" : "none"}>
											<button
												type="button"
												onClick={() =>
													onAction({
														type: "trace-query-changed",
														query: { sort: "slowest" },
													})
												}
											>
												Duration {sort === "slowest" ? "↓" : ""}
											</button>
										</th>
									</>
								)}
								<th scope="col" className="id-cell">
									Trace ID
								</th>
							</tr>
						</thead>
					)}
					<tbody
						style={{ paddingTop: window.offset, paddingBottom: window.totalHeight - window.end * height }}
					>
						{rows
							.slice(window.start, window.end)
							.map(({ id, name, trace, log, services, time, error, latency }, i) => {
								const status = error ? "Error" : trace?.active ? "Running" : "OK";
								const traceId = trace?.traceId ?? log?.traceId;
								return (
									<tr
										key={id}
										aria-rowindex={window.start + i + 1}
										className={`table-row${id === selected ? " selected" : ""}`}
										style={{ height }}
									>
										<td className="time-cell">
											<ChevronRight />
											<Timestamp ns={time} />
										</td>
										<td className="status-cell">
											{log ? (
												<Severity log={log} />
											) : (
												<span title={status} className={`badge ${status.toLowerCase()}`}>
													{status}
												</span>
											)}
										</td>
										<td className="name-cell">
											<button
												type="button"
												title={name}
												aria-current={id === selected || undefined}
												aria-label={trace ? `Open trace ${name}` : name}
												onClick={() =>
													onAction(
														log
															? { type: "log-selected", log }
															: { type: "trace-selected", traceId: id },
													)
												}
											>
												{name}
											</button>
										</td>
										<td className="service-cell" title={services.map(formatService).join(", ")}>
											{services[0] && <ServiceName service={services[0]} />}
											{services.length > 1 && <small>+{services.length - 1}</small>}
										</td>
										{trace && (
											<>
												<td className="span-cell">{trace.spanCount}</td>
												<td className="duration-cell">
													<span className="meter" title="Relative latency (log scale)">
														{trace.durationNs !== undefined && (
															<i style={{ width: `${(100 * latency) / longest}%` }} />
														)}
													</span>
													{formatNanoseconds(trace.durationNs)}
												</td>
											</>
										)}
										<td className="id-cell" title={traceId}>
											<code>{traceId?.slice(0, 8) ?? "—"}</code>
										</td>
										{compact && (
											<td className="summary-cell">
												<Timestamp ns={time} />
												{trace ? (
													<>
														<span>
															{trace.spanCount} {trace.spanCount === 1 ? "span" : "spans"}
														</span>
														<span>
															{services.length}{" "}
															{services.length === 1 ? "service" : "services"}
														</span>
													</>
												) : (
													services[0] && <ServiceName service={services[0]} />
												)}
											</td>
										)}
									</tr>
								);
							})}
					</tbody>
				</table>
			</div>
		</>
	);
}

// Search pages can be truncated. Plot only the interval covered by the loaded rows.
function ActivityChart({
	items,
	selected,
}: {
	items: readonly ReturnType<typeof describeResult>[];
	selected?: string;
}) {
	const times = items.flatMap((item) => item.time ?? []);
	if (times.length < 2) return null;
	let first = times[0] ?? 0n;
	let last = first;
	for (const t of times) {
		if (t < first) first = t;
		if (t > last) last = t;
	}
	const count = 52;
	const range = last - first;
	if (range < BigInt(count)) return null;
	const bins = Array.from({ length: count }, (_, i) => ({
		start: first + (range * BigInt(i)) / BigInt(count),
		total: 0,
		errors: 0,
		selected: false,
	}));
	for (const item of items) {
		const t = item.time;
		if (t === undefined) continue;
		const bin = bins[Math.min(count - 1, Number(((t - first) * BigInt(count)) / range))];
		if (!bin) continue;
		bin.total++;
		if (item.error) bin.errors++;
		if (item.id === selected) bin.selected = true;
	}
	const peak = Math.max(...bins.map((b) => b.total));
	return (
		<figure
			className="activity"
			aria-label={`Loaded results from ${localTime(first)} to ${localTime(last)}, peak ${peak} per interval`}
		>
			<div>
				{bins.map((b) => (
					<span
						key={String(b.start)}
						className={b.selected ? "current-bin" : ""}
						style={{ height: `${(100 * b.total) / peak}%` }}
						title={`${localTime(b.start)} · ${b.total} results, ${b.errors} errors`}
					>
						<i style={{ height: `${(100 * b.errors) / (b.total || 1)}%` }} />
					</span>
				))}
			</div>
			<figcaption>
				<time>{localTime(first).slice(0, 8)}</time>
				<time>{localTime(last).slice(0, 8)}</time>
			</figcaption>
		</figure>
	);
}

/** Shown until the first telemetry arrives. The Workspace keeps refreshing, so it is replaced on its own. */
function FirstService({ endpoint }: { endpoint: string }) {
	return (
		<div className="empty-state first-service">
			<RadioTower />
			<h2>Waiting for your first Service</h2>
			<p>Start your application with these settings. Its traces and logs appear here as they arrive.</p>
			<pre>
				{[
					"OTEL_SERVICE_NAME=my-service",
					`OTEL_EXPORTER_OTLP_ENDPOINT=${endpoint}`,
					"OTEL_EXPORTER_OTLP_PROTOCOL=http/protobuf",
				].join("\n")}
			</pre>
			<dl>
				<dt>No OpenTelemetry yet?</dt>
				<dd>
					Run <code>belfry skills install</code>, then ask your coding agent to connect the project to Belfry.
				</dd>
				<dt>Nothing arriving?</dt>
				<dd>
					Run <code>belfry doctor</code> to find out why.
				</dd>
			</dl>
		</div>
	);
}

export function EmptyResults({
	workspace,
	endpoint,
	storeEmpty,
	maxRangeMinutes,
	onRange,
	onClear,
}: {
	workspace: WorkspaceState;
	endpoint: string;
	storeEmpty: boolean;
	maxRangeMinutes: number;
	onRange: (minutes: number) => void;
	onClear: () => void;
}) {
	const { signal, serviceFilter, logCorrelation } = workspace;
	const { fromNs, toNs, text } = signal === "traces" ? workspace.traceQuery : workspace.logQuery;
	const minutes = Number(toNs - fromNs) / 60_000_000_000;
	const wider = [60, 360, 1440].find((range) => range > minutes && range <= maxRangeMinutes);
	const filtered = serviceFilter.length > 0 || text !== undefined || countAdvancedFilters(workspace) > 0;
	if (storeEmpty) return <FirstService endpoint={endpoint} />;
	return (
		<div className="empty-state">
			<SearchX />
			<h2>
				{logCorrelation
					? `No logs reference this ${logCorrelation.spanId ? "span" : "trace"}`
					: `No ${signal} in this time range`}
			</h2>
			{!logCorrelation && (
				<p>
					{filtered ? (
						"Try a wider time range or remove a filter."
					) : (
						<>
							Send OTLP/HTTP to{" "}
							<code>
								{endpoint}/v1/{signal}
							</code>
							.
						</>
					)}
				</p>
			)}
			<div className="empty-actions">
				{wider && !logCorrelation && (
					<button type="button" className="action" onClick={() => onRange(wider)}>
						Show last {wider === 60 ? "hour" : `${wider / 60} hours`}
					</button>
				)}
				{filtered && (
					<button type="button" className="action" onClick={onClear}>
						Clear filters
					</button>
				)}
			</div>
			{!logCorrelation && (
				<a href={`/api/ingestion/diagnostics?fromNs=${fromNs}&toNs=${toNs}&limit=100`}>Ingestion diagnostics</a>
			)}
		</div>
	);
}
