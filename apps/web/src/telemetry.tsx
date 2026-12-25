import type { LogSummary, ServiceIdentity, TraceSummary } from "@belfry/telemetry";
import { formatService, formatSeverity, formatTimestamp } from "@belfry/workspace";
import { CopyIcon } from "./icons.js";
import { serviceColor } from "./palette.js";

export type Result = TraceSummary | LogSummary;
export const timestamp = (log: LogSummary) => log.timestampNs ?? log.observedTimeNs;

function logLevel({ severityNumber: n, severityText }: LogSummary) {
	if (n !== undefined && n > 0) return n < 9 ? "debug" : n >= 17 ? "error" : n >= 13 ? "warning" : "info";
	const text = severityText?.trim() ?? "";
	if (/^(?:err(?:or)?|fatal|critical)[1-4]?$/i.test(text)) return "error";
	if (/^warn(?:ing)?[1-4]?$/i.test(text)) return "warning";
	return /^info[1-4]?$/i.test(text) ? "info" : "debug";
}

export function describeResult(item: Result) {
	if ("id" in item)
		return {
			id: item.id,
			name: item.bodyPreview || "Empty log body",
			time: timestamp(item),
			services: [item.service],
			error: logLevel(item) === "error",
			latency: 0,
			log: item,
			trace: undefined,
		};
	return {
		id: item.traceId,
		name: item.rootOperation || "Unnamed operation",
		time: item.startTimeNs,
		services: item.services,
		error: item.errorCount > 0,
		latency: Math.log1p(Number(item.durationNs ?? 0n) / 1e6),
		log: undefined,
		trace: item,
	};
}

export function localTime(ns: bigint) {
	const date = new Date(Number(ns / 1_000_000n));
	return `${date.toTimeString().slice(0, 8)}.${String(date.getMilliseconds()).padStart(3, "0")}`;
}

export function Timestamp({ ns }: { ns?: bigint }) {
	if (ns === undefined) return <span>—</span>;
	const iso = formatTimestamp(ns);
	return (
		<time dateTime={iso} title={iso}>
			{localTime(ns)}
		</time>
	);
}

export function ServiceName({ service, full = false }: { service: ServiceIdentity; full?: boolean }) {
	const identity = formatService(service);
	return (
		<span className="service-label" title={identity}>
			<i className="service-dot" style={{ background: serviceColor(service) }} />
			{full ? identity : service.name}
		</span>
	);
}

export function Severity({ log }: { log: LogSummary }) {
	const kind = logLevel(log);
	const n = log.severityNumber;
	const text = formatSeverity(n, log.severityText);
	return (
		<span className={`badge ${kind}`} title={text}>
			{text}
		</span>
	);
}

export function CopyId({
	kind,
	value,
	onNotice,
}: {
	kind: "trace" | "span" | "log";
	value: string;
	onNotice: (text: string) => void;
}) {
	async function copy() {
		try {
			await navigator.clipboard.writeText(value);
			onNotice(`Copied ${kind} ID`);
		} catch {
			onNotice(`Copy unavailable. ${kind} ID: ${value}`);
		}
	}
	return (
		<button type="button" className="copy-id" title={value} aria-label={`Copy ${kind} ID`} onClick={copy}>
			{value.slice(0, 8)}…<CopyIcon />
		</button>
	);
}
