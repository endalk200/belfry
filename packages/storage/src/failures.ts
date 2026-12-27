import type { CursorPosition, ErrorGroup, ErrorSearchQuery } from "@belfry/query-api";
import type { OtlpAnyValue, SpanDetail, TelemetryAttributes } from "@belfry/telemetry";
import { serviceIdentityKey } from "@belfry/telemetry";
import { Effect } from "effect";
import type { SqlClient as SqlClientType } from "effect/sql/SqlClient";

import { anyValueText } from "./record-codec.js";
import { type ServiceRow, serviceIdentityFromRow } from "./record-model.js";
import { placeholders, query } from "./sql.js";
import type { ErrorGroupResult, LogWriteRecord } from "./types.js";

/** OpenTelemetry severity 17 is the start of the ERROR range. */
const minimumFailureSeverity = 17;
const maxFailureMessageCharacters = 300;

/** What a failing record is grouped by. Records that did not fail have neither field. */
export type FailureProjection = { readonly message: string | null; readonly exceptionType: string | null };

const notAFailure: FailureProjection = { message: null, exceptionType: null };

export const spanFailure = (span: SpanDetail): FailureProjection => {
	if (span.status.code !== 2) return notAFailure;
	// The last exception is the one that ended the span; earlier ones may have been retried or handled.
	const exception = span.events
		.filter(({ name }) => name === "exception")
		.map(({ attributes }) => exceptionFrom(attributes))
		.reverse()
		.find(({ message, exceptionType }) => message !== undefined || exceptionType !== undefined);
	return {
		message:
			exception?.message ??
			firstLine(span.status.message) ??
			exception?.exceptionType ??
			firstLine(span.name) ??
			"",
		exceptionType: exception?.exceptionType ?? null,
	};
};

export const logFailure = (log: LogWriteRecord): FailureProjection => {
	if ((log.severityNumber ?? 0) < minimumFailureSeverity) return notAFailure;
	const exception = exceptionFrom(log.attributes);
	return {
		message:
			exception.message ??
			firstLine(anyValueText(log.body)) ??
			exception.exceptionType ??
			firstLine(log.eventName) ??
			"",
		exceptionType: exception.exceptionType ?? null,
	};
};

const exceptionFrom = (attributes: TelemetryAttributes) => ({
	message: firstLine(stringValue(attributes["exception.message"])),
	exceptionType: firstLine(stringValue(attributes["exception.type"])),
});

const stringValue = (value: OtlpAnyValue | undefined): string | undefined =>
	value?.type === "string" ? value.value : undefined;

const firstLine = (text: string | undefined): string | undefined => {
	const line = text
		?.split(/\r\n|\r|\n/u)
		.map((candidate) => candidate.trim())
		.find((candidate) => candidate !== "");
	if (line === undefined) return undefined;
	const characters = [...line];
	return characters.length > maxFailureMessageCharacters
		? `${characters.slice(0, maxFailureMessageCharacters - 1).join("")}…`
		: line;
};

type ErrorGroupRow = ServiceRow & {
	readonly message: string;
	readonly exception_type: string | null;
	readonly failing_spans: bigint;
	readonly failing_logs: bigint;
	readonly trace_count: bigint;
	readonly first_ns: bigint;
	readonly last_ns: bigint;
	readonly record_key: string;
	readonly latest_ns: bigint;
	readonly latest_trace_id: string | null;
	readonly latest_span_id: string | null;
	readonly latest_log_id: string | null;
};

/** `firstLine` in SQL, for records stored before their failure message was. */
const firstLineSql = (column: string): string => {
	const text = `ltrim(replace(${column}, char(13), char(10)), char(10) || char(9) || ' ')`;
	const line = `rtrim(substr(${text}, 1, instr(${text} || char(10), char(10)) - 1))`;
	return `CASE WHEN length(${line}) > ${maxFailureMessageCharacters}
		THEN substr(${line}, 1, ${maxFailureMessageCharacters - 1}) || '…' ELSE ${line} END`;
};

export const buildErrorGroupQuery = (
	client: SqlClientType,
	request: ErrorSearchQuery,
	cursor?: CursorPosition,
): Effect.Effect<ErrorGroupResult, unknown> => {
	const serviceKeys = request.services.map(serviceIdentityKey);
	const serviceClause = serviceKeys.length === 0 ? "" : `AND service_key IN (${placeholders(serviceKeys.length)})`;
	const cursorClause = cursor === undefined ? "" : "WHERE (g.last_ns < ? OR (g.last_ns = ? AND g.record_key > ?))";
	const range = [request.fromNs, request.toNs, ...serviceKeys];
	const parameters: Array<unknown> = [...range, minimumFailureSeverity, ...range];
	if (cursor !== undefined) parameters.push(cursor.timeNs, cursor.timeNs, cursor.id);
	parameters.push(request.limit + 1);

	// Records stored before failure_message existed fall back to what their other columns still hold.
	return query<ErrorGroupRow>(
		client,
		`WITH failures AS (
			SELECT service_key, start_time_ns AS time_ns, trace_id, span_id, NULL AS log_id,
				'span:' || trace_id || ':' || span_id AS record_key, exception_type,
				COALESCE(failure_message, NULLIF(${firstLineSql("json_extract(detail_json, '$.status.message')")}, ''), ${firstLineSql("name")}) AS message
			FROM spans WHERE status_code = 2 AND start_time_ns BETWEEN ? AND ? ${serviceClause}
			UNION ALL
			SELECT service_key, COALESCE(timestamp_ns, observed_time_ns) AS time_ns, trace_id, span_id, log_id,
				'log:' || log_id AS record_key, exception_type,
				COALESCE(failure_message, ${firstLineSql("body_preview")}) AS message
			FROM logs WHERE severity_number >= ?
				AND COALESCE(timestamp_ns, observed_time_ns) BETWEEN ? AND ? ${serviceClause}
		), ranked AS (
			SELECT *,
				ROW_NUMBER() OVER (PARTITION BY service_key, message ORDER BY time_ns DESC, record_key) AS recency,
				ROW_NUMBER() OVER (
					PARTITION BY service_key, message ORDER BY trace_id IS NULL, time_ns DESC, record_key
				) AS example
			FROM failures
		), g AS (
			SELECT service_key, message, MAX(exception_type) AS exception_type,
				SUM(log_id IS NULL) AS failing_spans, SUM(log_id IS NOT NULL) AS failing_logs,
				COUNT(DISTINCT trace_id) AS trace_count,
				MIN(time_ns) AS first_ns, MAX(time_ns) AS last_ns,
				MAX(CASE WHEN recency = 1 THEN record_key END) AS record_key,
				MAX(CASE WHEN example = 1 THEN time_ns END) AS latest_ns,
				MAX(CASE WHEN example = 1 THEN trace_id END) AS latest_trace_id,
				MAX(CASE WHEN example = 1 THEN span_id END) AS latest_span_id,
				MAX(CASE WHEN example = 1 THEN log_id END) AS latest_log_id
			FROM ranked GROUP BY service_key, message
		)
		SELECT g.*, s.namespace, s.name, s.environment, s.unknown_service
		FROM g JOIN services s ON s.service_key = g.service_key
		${cursorClause}
		ORDER BY g.last_ns DESC, g.record_key ASC LIMIT ?`,
		parameters,
	).pipe(
		Effect.map((rows) => {
			const pageRows = rows.slice(0, request.limit);
			const last = pageRows.at(-1);
			return {
				page: {
					items: pageRows.map(errorGroupFromRow),
					bounds: { fromNs: request.fromNs, toNs: request.toNs, limit: request.limit },
					truncated: rows.length > request.limit,
				},
				...(last === undefined ? {} : { lastPosition: { timeNs: last.last_ns, id: last.record_key } }),
			};
		}),
	);
};

const errorGroupFromRow = (row: ErrorGroupRow): ErrorGroup => ({
	service: serviceIdentityFromRow(row),
	message: row.message,
	...(row.exception_type === null ? {} : { exceptionType: row.exception_type }),
	spanCount: Number(row.failing_spans),
	logCount: Number(row.failing_logs),
	traceCount: Number(row.trace_count),
	firstSeenNs: row.first_ns,
	lastSeenNs: row.last_ns,
	latest: {
		timeNs: row.latest_ns,
		...(row.latest_trace_id === null ? {} : { traceId: row.latest_trace_id }),
		...(row.latest_span_id === null ? {} : { spanId: row.latest_span_id }),
		...(row.latest_log_id === null ? {} : { logId: row.latest_log_id }),
	},
});
