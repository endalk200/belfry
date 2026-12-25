import type { LogDetail, LogSummary, OtlpAnyValue, SpanDetail, TelemetryAttributes } from "@belfry/telemetry";
import {
	formatAnyValue,
	formatNanoseconds,
	formatSpanStatus,
	formatTimestamp,
	type WorkspaceAction,
} from "@belfry/workspace";
import { ArrowUpRight, FileText, Layers, X } from "lucide-react";
import { useRef, useState } from "react";
import { CopyId, ServiceName, Severity, Timestamp, timestamp } from "./telemetry.js";
import { useVirtualWindow } from "./virtual-list.js";

type Actions = { onAction: (action: WorkspaceAction) => void; onNotice: (message: string) => void };
type SectionState = { section: string; onSection: (section: string) => void };

export function CorrelatedLogs({
	logs,
	label,
	onAction,
	selected,
}: {
	logs: readonly LogSummary[];
	label: string;
	selected?: string;
	onAction: Actions["onAction"];
}) {
	const container = useRef<HTMLDivElement>(null);
	const height = 42;
	const virtual = useVirtualWindow(container, logs.length, height, {
		selectedId: selected,
		selectedIndex: logs.findIndex((log) => log.id === selected),
	});
	return (
		<section className="correlated-logs" aria-label={label} ref={container}>
			<div style={{ height: virtual.totalHeight, paddingTop: virtual.offset }}>
				{logs.slice(virtual.start, virtual.end).map((log) => (
					<button
						type="button"
						key={log.id}
						className="correlated-log"
						style={{ height }}
						aria-pressed={selected === log.id}
						title={log.bodyPreview}
						onClick={() => onAction({ type: "log-selected", log })}
					>
						<Timestamp ns={timestamp(log)} />
						<Severity log={log} />
						<span className="log-preview">{log.bodyPreview || "Empty log body"}</span>
						<ServiceName service={log.service} />
					</button>
				))}
			</div>
		</section>
	);
}

export function SpanInspector({
	span,
	logs,
	onNotice,
	onAction,
	section,
	onSection,
}: Actions & SectionState & { span: SpanDetail; logs: readonly LogSummary[] }) {
	const status = formatSpanStatus(span);
	const duration = span.endTimeNs === undefined ? undefined : span.endTimeNs - span.startTimeNs;
	return (
		<article className="inspector" aria-label="Span details">
			<header className="section-heading">
				<Layers />
				<h2>Span details</h2>
				<CopyId kind="span" value={span.spanId} onNotice={onNotice} />
			</header>
			<div className="record-summary">
				<h3>{span.name}</h3>
				<div className="record-meta">
					<span className={`badge ${status.toLowerCase()}`}>{status}</span>
					{formatNanoseconds(duration)}
					<Timestamp ns={span.startTimeNs} />
				</div>
				{span.status.message && (
					<p className={status === "Error" ? "error" : undefined}>{span.status.message}</p>
				)}
				<ServiceName service={span.service} full />
				{span.warnings.map((warning) => (
					<p key={warning} className="warning">
						{warning}
					</p>
				))}
			</div>
			<section className="span-logs">
				<button
					type="button"
					className="text-button"
					aria-label="Open correlated logs for selected span"
					onClick={() => onAction({ type: "span-logs-opened" })}
				>
					Span logs ({span.logCount}) <ArrowUpRight />
				</button>
				{logs.length > 0 && (
					<CorrelatedLogs label="Selected-span-correlated logs" logs={logs} onAction={onAction} />
				)}
				{logs.length < span.logCount && (
					<p className="empty-note">
						Showing {logs.length} of {span.logCount} records. Open span logs for more.
					</p>
				)}
			</section>
			<RecordSections record={span} onAction={onAction} section={section} onSection={onSection} />
		</article>
	);
}

export function LogDetailView({
	log,
	onNotice,
	onAction,
	onClose,
	results,
	inTrace,
}: Actions & { log: LogDetail; onClose: () => void; results: readonly LogSummary[]; inTrace: boolean }) {
	const [section, setSection] = useState("Attributes");
	const related = log.traceId ? results.filter((r) => r.traceId === log.traceId && r.id !== log.id) : [];
	return (
		<article className="inspector log-detail" aria-label="Log record">
			<header className="section-heading">
				<FileText />
				<h2>Log record</h2>
				<CopyId kind="log" value={log.id} onNotice={onNotice} />
				<button type="button" className="icon-button" aria-label="Close log" onClick={onClose}>
					<X />
				</button>
			</header>
			<div className="record-summary">
				<div className="record-meta">
					<Severity log={log} />
					<Timestamp ns={timestamp(log)} />
				</div>
				<h3 className="log-title">{log.bodyPreview || "Empty log body"}</h3>
				<ServiceName service={log.service} full />
				{log.traceId && (
					<button
						type="button"
						className="action"
						aria-label={log.spanId ? "Open complete trace and focus span" : "Open complete trace"}
						onClick={() => {
							if (inTrace && log.traceId && log.spanId)
								onAction({ type: "span-selected", traceId: log.traceId, spanId: log.spanId });
							else if (inTrace) onClose();
							else onAction({ type: "correlated-trace-opened", log });
						}}
					>
						{log.spanId ? "View span in trace" : "View trace"}
						<ArrowUpRight />
					</button>
				)}
			</div>
			{(log.truncated || log.body.type !== "string" || log.bodyPreview !== log.body.value) && (
				<section className="log-body">
					<h3>Complete body</h3>
					<pre>{formatAnyValue(log.body)}</pre>
				</section>
			)}
			<RecordSections record={log} onAction={onAction} section={section} onSection={setSection} />
			{inTrace && (
				<button type="button" className="text-button" onClick={onClose}>
					Back to span
				</button>
			)}
			{related.length > 0 && (
				<section className="related-logs">
					<h3>Same trace in these results</h3>
					<CorrelatedLogs logs={related} onAction={onAction} label="Logs with the same trace ID" />
				</section>
			)}
		</article>
	);
}

type RecordData = SpanDetail | LogDetail;
function RecordSections({
	record,
	onAction,
	section,
	onSection,
}: SectionState & { record: RecordData; onAction: Actions["onAction"] }) {
	const log = "id" in record;
	const sections = log ? ["Attributes", "Details"] : ["Attributes", "Events", "Links", "Details"];
	const counts: Record<string, number> = log ? {} : { Events: record.events.length, Links: record.links.length };
	return (
		<>
			<nav className="record-sections" aria-label={log ? "Log sections" : "Span sections"}>
				{sections.map((name) => (
					<button type="button" aria-pressed={section === name} onClick={() => onSection(name)} key={name}>
						{name}
						{counts[name] !== undefined && ` (${counts[name]})`}
					</button>
				))}
			</nav>
			{section === "Attributes" && (
				<>
					<Attributes
						name={log ? "Log attributes" : "Span attributes"}
						attributes={record.attributes}
						filterable={record.filterableAttributeKeys}
						onFilter={(key, value) =>
							onAction({ type: "attribute-filter-promoted", signal: log ? "logs" : "traces", key, value })
						}
					/>
					<AttributeGroup name="Resource attributes" attributes={record.resource.attributes} />
					<AttributeGroup name="Scope attributes" attributes={record.scope.attributes ?? {}} />
				</>
			)}
			{section === "Details" && <Metadata record={record} />}
			{!log &&
				section === "Events" &&
				(record.events.length === 0 ? (
					<p className="empty-note">No span events.</p>
				) : (
					record.events.map((event) => (
						<section className="record-item" key={`${event.timeNs}-${event.name}`}>
							<h3>{event.name}</h3>
							<p>
								{formatTimestamp(event.timeNs)} · dropped attributes {event.droppedAttributesCount ?? 0}
							</p>
							<Attributes name="Event attributes" attributes={event.attributes} />
						</section>
					))
				))}
			{!log &&
				section === "Links" &&
				(record.links.length === 0 ? (
					<p className="empty-note">No span links.</p>
				) : (
					record.links.map((link) => (
						<section className="record-item" key={`${link.traceId}-${link.spanId}`}>
							<h3>Linked span</h3>
							<code>
								{link.traceId} / {link.spanId}
							</code>
							<p>
								Trace state {link.traceState ?? "none"} · flags {link.flags ?? 0} · dropped attributes{" "}
								{link.droppedAttributesCount ?? 0}
							</p>
							<Attributes name="Link attributes" attributes={link.attributes} />
						</section>
					))
				))}
		</>
	);
}

function Metadata({ record }: { record: RecordData }) {
	const fields = {
		"Trace ID": record.traceId ?? "Uncorrelated",
		"Span ID": record.spanId ?? "None",
		...("id" in record
			? {
					Timestamp: formatTimestamp(record.timestampNs),
					Observed: formatTimestamp(record.observedTimeNs),
					"Severity number": record.severityNumber ?? "Unspecified",
					"Trace flags": record.traceFlags ?? 0,
					"Event name": record.eventName ?? "None",
					"Preview truncated": record.truncated ? "Yes" : "No",
					"Dropped log attributes": record.droppedAttributesCount ?? 0,
				}
			: {
					Parent: record.parentSpanId ?? "Root",
					Kind:
						["Unspecified", "Internal", "Server", "Client", "Producer", "Consumer"][record.kind] ??
						"Unspecified",
					Started: formatTimestamp(record.startTimeNs),
					Ended: record.endTimeNs === undefined ? "Running" : formatTimestamp(record.endTimeNs),
					"Trace state": record.traceState ?? "None",
					Flags: record.flags ?? 0,
					"Dropped span attributes": record.droppedAttributesCount ?? 0,
					"Dropped events": record.droppedEventsCount ?? 0,
					"Dropped links": record.droppedLinksCount ?? 0,
				}),
		Scope: record.scope.name || "Unnamed",
		Version: record.scope.version ?? "None",
		"Dropped resource attributes": record.resource.droppedAttributesCount ?? 0,
		"Dropped scope attributes": record.scope.droppedAttributesCount ?? 0,
	};
	return (
		<dl className="fields">
			{Object.entries(fields).map(([name, value]) => (
				<div key={name}>
					<dt>{name}</dt>
					<dd>{value}</dd>
				</div>
			))}
		</dl>
	);
}

function AttributeGroup({ name, attributes }: { name: string; attributes: TelemetryAttributes }) {
	return (
		<details className="attribute-group">
			<summary>
				{name}
				<small>{Object.keys(attributes).length}</small>
			</summary>
			<Attributes name={name} attributes={attributes} />
		</details>
	);
}

function scalar(value: OtlpAnyValue) {
	switch (value.type) {
		case "string":
		case "integer":
		case "boolean":
		case "double":
			return String(value.value);
		default:
			return undefined;
	}
}

function Attributes({
	name,
	attributes,
	filterable,
	onFilter,
}: {
	name: string;
	attributes: TelemetryAttributes;
	filterable?: readonly string[];
	onFilter?: (key: string, value: string) => void;
}) {
	const entries = Object.entries(attributes).sort(([a], [b]) => a.localeCompare(b));
	if (!entries.length) return <p className="empty-note">No attributes.</p>;
	return (
		<dl className="fields" aria-label={name}>
			{entries.map(([key, value]) => {
				const filter = scalar(value);
				return (
					<div key={key}>
						<dt>
							<code>{key}</code>
							<small>{value.type}</small>
						</dt>
						<dd>
							<span>{formatAnyValue(value)}</span>
							{filter !== undefined && filterable?.includes(key) && onFilter && (
								<button
									className="attribute-filter"
									type="button"
									aria-label={`Filter ${name === "Log attributes" ? "logs" : "traces"} by ${key} equals ${filter}`}
									onClick={() => onFilter(key, filter)}
								>
									Filter
								</button>
							)}
						</dd>
					</div>
				);
			})}
		</dl>
	);
}
