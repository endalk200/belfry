import { type LogSummary, serviceIdentityKey, type TraceDetail } from "@belfry/telemetry";
import {
	buildTraceWaterfall,
	formatNanoseconds,
	formatService,
	formatSpanStatus,
	formatTimestamp,
	type WorkspaceAction,
	type WorkspaceState,
} from "@belfry/workspace";
import {
	ArrowUpRight,
	ChevronDown,
	ChevronRight,
	CircleAlert,
	Clock3,
	FileText,
	GanttChart,
	Layers,
	Minus,
	Plus,
	Timer,
	X,
} from "lucide-react";
import { type CSSProperties, type ReactNode, useLayoutEffect, useMemo, useRef, useState } from "react";
import { CorrelatedLogs, SpanInspector } from "./details.js";
import { serviceColor } from "./palette.js";
import { CopyId, ServiceName, Timestamp } from "./telemetry.js";
import { useVirtualWindow } from "./virtual-list.js";

type TraceProps = {
	trace: TraceDetail;
	workspace: WorkspaceState;
	onAction: (action: WorkspaceAction) => void;
};

export function TraceDetailView({
	trace,
	logs,
	logsTruncated,
	workspace,
	onAction,
	onNotice,
	onClose,
	logInspector,
}: TraceProps & {
	logs: readonly LogSummary[];
	logsTruncated: boolean;
	logInspector: ReactNode;
	onNotice: (message: string) => void;
	onClose: () => void;
}) {
	const span = trace.spans.find((s) => s.spanId === workspace.selectedSpanId);
	const [inspect, setInspect] = useState(false);
	// Opening a log unmounts the span inspector, so its section lives here.
	const [spanSection, setSpanSection] = useState("Attributes");
	const showingInspector = inspect || !!logInspector;
	const inspector = useRef<HTMLElement>(null);
	const recordId = workspace.selectedLogId ?? workspace.selectedSpanId;
	useLayoutEffect(() => {
		if (recordId && inspector.current) inspector.current.scrollTop = 0;
	}, [recordId]);
	const status = trace.errorCount ? "error" : trace.active ? "running" : "ok";
	const inspectSpan = (id: string) => {
		onAction({ type: "span-selected", traceId: trace.traceId, spanId: id });
		setInspect(true);
	};
	const backToTrace = () => {
		if (logInspector) onAction({ type: "detail-closed", detail: "log" });
		setInspect(false);
	};
	return (
		<article className={`trace-detail${showingInspector ? " inspecting" : ""}`} aria-label="Trace detail">
			<nav className="mobile-navigation" aria-label="Trace panels">
				<button type="button" aria-pressed={!showingInspector} onClick={backToTrace}>
					Trace
				</button>
				<button
					type="button"
					aria-pressed={showingInspector}
					disabled={!logInspector && !span}
					onClick={() => setInspect(true)}
				>
					{logInspector ? "Log record" : "Span details"}
				</button>
				<button type="button" aria-label="Close trace detail" className="icon-button" onClick={onClose}>
					<X />
				</button>
			</nav>
			<div className="trace-content">
				<header className="detail-heading">
					<div className="heading-line">
						<h1>{trace.rootOperation || "Unnamed operation"}</h1>
						<span className={`badge ${status}`}>
							{status === "ok" ? "OK" : status === "error" ? "Error" : "Running"}
						</span>
						<CopyId kind="trace" value={trace.traceId} onNotice={onNotice} />
						<button type="button" aria-label="Close trace detail" className="icon-button" onClick={onClose}>
							<X />
						</button>
					</div>
					<div className="trace-stats">
						<strong>
							<Timer />
							{formatNanoseconds(trace.durationNs)}
						</strong>
						<span>
							<Layers />
							{trace.spanCount} {trace.spanCount === 1 ? "span" : "spans"}
						</span>
						<span>
							{trace.services.length} {trace.services.length === 1 ? "service" : "services"}
						</span>
						<span>
							<FileText />
							{logs.length}
							{logsTruncated ? "+" : ""} {logs.length === 1 ? "log" : "logs"}
						</span>
						{trace.errorCount > 0 && (
							<span className="error">
								<CircleAlert />
								{trace.errorCount} {trace.errorCount === 1 ? "error" : "errors"}
							</span>
						)}
						<span>
							<Clock3 />
							<Timestamp ns={trace.startTimeNs} />
						</span>
					</div>
					<details className="trace-context">
						<summary>Trace context</summary>
						<code>{trace.traceId}</code>
						<span>{trace.active ? "Running" : "Complete"}</span>
						<time>{formatTimestamp(trace.startTimeNs)}</time>
						{trace.services.map((service) => (
							<ServiceName key={serviceIdentityKey(service)} service={service} full />
						))}
					</details>
					{trace.warnings.map((warning) => (
						<p className="warning" key={warning}>
							{warning}
						</p>
					))}
					{trace.spansTruncated && (
						<p className="warning">
							Showing {trace.spans.length} of {trace.spanCount} spans. The waterfall is incomplete.
						</p>
					)}
				</header>
				<Waterfall trace={trace} workspace={workspace} onAction={onAction} inspectSpan={inspectSpan} />
				<section className="trace-log-strip">
					<header className="section-heading">
						<FileText />
						<h2>Trace logs</h2>
						<span className="count">
							{logs.length}
							{logsTruncated ? "+" : ""}
						</span>
						<button
							className="text-button"
							type="button"
							aria-label="Open correlated trace logs"
							onClick={() => onAction({ type: "trace-logs-opened" })}
						>
							Open in Logs
							<ArrowUpRight />
						</button>
					</header>
					{logs.length ? (
						<CorrelatedLogs
							logs={logs}
							label="Trace-correlated logs"
							onAction={onAction}
							selected={workspace.selectedLogId}
						/>
					) : (
						<p className="empty-note">No logs reference this trace.</p>
					)}
				</section>
			</div>
			<aside className="inspector-pane" aria-label="Inspector" ref={inspector}>
				{logInspector ??
					(span ? (
						<SpanInspector
							span={span}
							logs={logs.filter((log) => log.spanId === span.spanId)}
							onNotice={onNotice}
							onAction={onAction}
							section={spanSection}
							onSection={setSpanSection}
						/>
					) : (
						<p className="empty-note">No span selected.</p>
					))}
			</aside>
		</article>
	);
}

function durationOf(trace: TraceDetail) {
	if (trace.durationNs !== undefined && trace.durationNs > 0n) return trace.durationNs;
	let length = 1n;
	for (const span of trace.spans) {
		const end = (span.endTimeNs ?? span.startTimeNs) - trace.startTimeNs;
		if (end > length) length = end;
	}
	return length;
}

function Waterfall({ trace, workspace, onAction, inspectSpan }: TraceProps & { inspectSpan: (id: string) => void }) {
	const [highlight, setHighlight] = useState<string>();
	const [zoom, setZoom] = useState(1);
	const container = useRef<HTMLDivElement>(null);
	const rows = useMemo(
		() => buildTraceWaterfall(trace.spans, workspace.collapsedSpanIds),
		[trace.spans, workspace.collapsedSpanIds],
	);
	const index = rows.findIndex((row) => row.span.spanId === workspace.selectedSpanId);
	const serviceNames = useMemo(() => {
		const counts = new Map<string, number>();
		for (const { name } of trace.services) counts.set(name, (counts.get(name) ?? 0) + 1);
		return counts;
	}, [trace.services]);
	const rowHeight = 38;
	const virtual = useVirtualWindow(container, rows.length, rowHeight, {
		overscan: 8,
		selectedIndex: index,
		selectedId: workspace.selectedSpanId,
		headerHeight: 34,
	});
	const duration = durationOf(trace);
	return (
		<section className="waterfall">
			<header className="section-heading">
				<GanttChart />
				<h2 aria-label="Span waterfall">Waterfall</h2>
				<span className="count">{rows.length}</span>
				<div className="scale">
					<button type="button" onClick={() => setZoom(zoom / 2)} disabled={zoom <= 1} aria-label="Zoom out">
						<Minus />
					</button>
					<button type="button" title="Reset scale" onClick={() => setZoom(1)}>
						{zoom}×
					</button>
					<button type="button" onClick={() => setZoom(zoom * 2)} disabled={zoom >= 8} aria-label="Zoom in">
						<Plus />
					</button>
				</div>
			</header>
			<div className="legend">
				{trace.services.map((service) => {
					const id = serviceIdentityKey(service);
					const active = highlight === id;
					const duplicate = (serviceNames.get(service.name) ?? 0) > 1;
					return (
						<button
							type="button"
							key={id}
							aria-label={`Highlight ${formatService(service)}`}
							aria-pressed={active}
							onClick={() => setHighlight(active ? undefined : id)}
						>
							<ServiceName service={service} full={duplicate} />
						</button>
					);
				})}
			</div>
			<div ref={container} className="waterfall-scroll">
				<div className="waterfall-canvas" style={{ width: `${100 * zoom}%` }}>
					<div className="ruler">
						<span>Span</span>
						<div>
							{[0, 1, 2, 3, 4].map((i) => (
								<span key={i}>{i === 0 ? "0" : formatNanoseconds((duration * BigInt(i)) / 4n)}</span>
							))}
						</div>
						<span>Duration</span>
					</div>
					<div style={{ height: virtual.totalHeight, paddingTop: virtual.offset }}>
						{rows
							.slice(virtual.start, virtual.end)
							.map(({ span, depth, hasChildren, collapsed, hiddenDescendantCount }) => {
								const start = span.startTimeNs - trace.startTimeNs;
								const length =
									span.endTimeNs === undefined ? undefined : span.endTimeNs - span.startTimeNs;
								const status = formatSpanStatus(span);
								const color = serviceColor(span.service);
								const duplicate = (serviceNames.get(span.service.name) ?? 0) > 1;
								const dimmed =
									highlight !== undefined && highlight !== serviceIdentityKey(span.service);
								const indent = Math.min(depth, 10) * 13;
								const label = formatNanoseconds(length);
								return (
									<div
										className={`waterfall-row${dimmed ? " dimmed" : ""}`}
										key={span.spanId}
										style={{ height: rowHeight }}
									>
										<div
											className="span-name"
											style={{ "--indent": `${indent + 8}px` } as CSSProperties}
										>
											{hasChildren ? (
												<button
													type="button"
													className="collapse"
													aria-expanded={!collapsed}
													aria-label={`${collapsed ? "Expand" : "Collapse"} ${span.name}`}
													onClick={() =>
														onAction({ type: "span-collapse-toggled", spanId: span.spanId })
													}
												>
													{collapsed ? <ChevronRight /> : <ChevronDown />}
												</button>
											) : (
												<span className="leaf" />
											)}
											<i style={{ background: color }} />
											<span className="span-label">
												{span.name}
												{duplicate && <small>{formatService(span.service)}</small>}
											</span>
											{status === "Error" && (
												<CircleAlert className="span-error" aria-label="Error" />
											)}
											{collapsed && <small>+{hiddenDescendantCount}</small>}
											{span.logCount > 0 && <FileText />}
										</div>
										<button
											type="button"
											className="timeline"
											aria-label={`Inspect span ${span.name}`}
											aria-pressed={span.spanId === workspace.selectedSpanId}
											title={`${span.name} · ${formatService(span.service)} · ${status} · +${formatNanoseconds(start)} · ${label}`}
											onClick={() => inspectSpan(span.spanId)}
										>
											<span className="track">
												<span
													className={`timeline-bar${length === undefined ? " ongoing" : ""}`}
													style={{
														backgroundColor: status === "Error" ? "var(--red)" : color,
														left: `${(100 * Number(start)) / Number(duration)}%`,
														width: `${(100 * Number(length ?? duration - start)) / Number(duration)}%`,
													}}
												/>
											</span>
										</button>
										<span className="span-duration">{label}</span>
									</div>
								);
							})}
					</div>
				</div>
			</div>
		</section>
	);
}
