import { AsyncLocalStorage } from "node:async_hooks";

const endpoint = process.env.OTEL_EXPORTER_OTLP_ENDPOINT;
const current = new AsyncLocalStorage();
const queue = { spans: [], logs: [] };

const id = (bytes) => Buffer.from(crypto.getRandomValues(new Uint8Array(bytes))).toString("hex");
const now = () => `${BigInt(Math.round((performance.timeOrigin + performance.now()) * 1000)) * 1000n}`;
const value = (item) =>
	typeof item === "number"
		? Number.isInteger(item)
			? { intValue: item }
			: { doubleValue: item }
		: typeof item === "boolean"
			? { boolValue: item }
			: { stringValue: String(item) };
const attributes = (values) => Object.entries(values).map(([key, item]) => ({ key, value: value(item) }));

const resource = {
	attributes: attributes({
		"service.name": process.env.OTEL_SERVICE_NAME ?? "unknown_service",
		...Object.fromEntries(
			(process.env.OTEL_RESOURCE_ATTRIBUTES ?? "")
				.split(",")
				.filter(Boolean)
				.map((pair) => pair.split("=")),
		),
	}),
};

export const withSpan = async (name, values, run) => {
	const parent = current.getStore();
	const span = {
		traceId: parent?.traceId ?? id(16),
		spanId: id(8),
		...(parent === undefined ? {} : { parentSpanId: parent.spanId }),
		name,
		kind: parent === undefined ? 2 : 1,
		startTimeUnixNano: now(),
		attributes: attributes(values),
		events: [],
		status: {},
	};
	try {
		return await current.run(span, run);
	} catch (error) {
		span.status = { code: 2, message: error.message };
		if (!error.recorded) {
			error.recorded = true;
			span.events.push({
				name: "exception",
				timeUnixNano: now(),
				attributes: attributes({
					"exception.type": error.name,
					"exception.message": error.message,
					"exception.stacktrace": error.stack ?? "",
				}),
			});
		}
		throw error;
	} finally {
		span.endTimeUnixNano = now();
		queue.spans.push(span);
	}
};

const severities = { info: 9, warn: 13, error: 17 };
export const log = (level, message, values = {}) => {
	const span = current.getStore();
	queue.logs.push({
		timeUnixNano: now(),
		severityNumber: severities[level],
		severityText: level.toUpperCase(),
		body: { stringValue: message },
		attributes: attributes(values),
		...(span === undefined ? {} : { traceId: span.traceId, spanId: span.spanId }),
	});
};

const send = async (path, body) => {
	await fetch(`${endpoint}${path}`, {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify(body),
	}).catch(() => {});
};

export const flush = async () => {
	const spans = queue.spans.splice(0);
	const logs = queue.logs.splice(0);
	if (endpoint === undefined) return;
	const scope = { name: "orders-api" };
	await Promise.all([
		spans.length > 0 && send("/v1/traces", { resourceSpans: [{ resource, scopeSpans: [{ scope, spans }] }] }),
		logs.length > 0 && send("/v1/logs", { resourceLogs: [{ resource, scopeLogs: [{ scope, logRecords: logs }] }] }),
	]);
};

setInterval(flush, 2_000).unref();
for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => flush().finally(() => process.exit(0)));
