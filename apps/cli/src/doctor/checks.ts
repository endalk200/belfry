import { BelfryConfig, type BelfryConfiguration, daemonEndpoint, validateBelfryConfig } from "@belfry/config";
import { DaemonManager, type DaemonStatus, daemonServiceVersion } from "@belfry/daemon/lifecycle";
import type { Diagnostic, ServiceSummary } from "@belfry/query-api";
import type { ServiceIdentity } from "@belfry/telemetry";
import { Effect } from "effect";

import { type Connection, connectTo, withBody } from "../query/connection.js";
import { QueryFailure } from "../query/failure.js";
import { lastSeen, type TimeRange } from "../query/search.js";
import { selectServices, similarFirst } from "../query/services.js";
import { count, escapeControls, oneLine, serviceName } from "../query/text.js";
import { formatInstant, formatRoughDuration } from "../query/time.js";
import { inspectSkills } from "../skills/installer.js";
import { VERSION } from "../version.js";
import { checkEnvironment } from "./environment.js";

export type Check = {
	readonly name: string;
	readonly status: "pass" | "warning" | "failure";
	readonly message: string;
	/** What to do about a warning or failure. */
	readonly next?: string;
};

const pass = (name: string, message: string): Check => ({ name, status: "pass", message });
const warning = (name: string, message: string, next: string): Check => ({ name, status: "warning", message, next });
const failure = (name: string, message: string, next: string): Check => ({ name, status: "failure", message, next });

const setupHint = (endpoint: string): string =>
	`Check that the application is running, that its exporter sends OTLP over HTTP to ${endpoint}, and that it flushes before it exits. The belfry-setup skill covers each step.`;

export const runChecks = (range: TimeRange, requested: ReadonlyArray<string>) =>
	Effect.gen(function* () {
		const configuration = yield* BelfryConfig;
		const status = yield* (yield* DaemonManager).status;
		const endpoint =
			status.state === "running"
				? status.registry.endpoint
				: daemonEndpoint(configuration.daemon.host, configuration.daemon.port);
		const [configurationChecks, daemonChecks, skillChecks] = yield* Effect.all(
			[checkConfiguration, checkDaemon(status, configuration, range, requested), checkSkills(configuration)],
			{ concurrency: "unbounded" },
		);
		return [
			...configurationChecks,
			...daemonChecks,
			...checkEnvironment(process.env, endpoint),
			...skillChecks,
		] satisfies ReadonlyArray<Check>;
	});

const checkConfiguration = Effect.map(validateBelfryConfig, (report): ReadonlyArray<Check> => {
	const problems = [report.file, report.env, report.effective].filter(({ _tag }) => _tag !== "valid");
	const invalid = problems.filter(({ _tag }) => _tag === "invalid");
	return invalid.length > 0
		? invalid.map(({ message }) =>
				failure("configuration", message, "Correct it, then run: belfry config validate"),
			)
		: [pass("configuration", problems[0]?.message ?? `${report.path.path} is valid.`)];
});

const checkDaemon = (
	status: DaemonStatus,
	configuration: BelfryConfiguration,
	range: TimeRange,
	requested: ReadonlyArray<string>,
): Effect.Effect<ReadonlyArray<Check>> => {
	if (status.state !== "running") {
		return Effect.succeed([
			failure(
				"daemon",
				`${status.message} Nothing is receiving telemetry, so what applications send now is lost.`,
				status.state === "unhealthy"
					? "Run belfry daemon serve to see why, or stop the process that uses the port."
					: "Run: belfry daemon start",
			),
		]);
	}
	const version = daemonServiceVersion(status.registry);
	const daemon =
		version === VERSION
			? pass("daemon", `Belfry ${VERSION} is receiving at ${status.registry.endpoint}.`)
			: warning(
					"daemon",
					`The running Daemon is Belfry ${version ?? "from an early release"}, and this command is ${VERSION}.`,
					"When nobody else is using it, run: belfry daemon restart",
				);
	return Effect.gen(function* () {
		const connection = yield* connectTo(status.registry.endpoint, version, configuration);
		const checks = yield* Effect.all(
			[
				checkHealth(connection),
				checkIngestion(connection, range),
				checkArrival(connection, range, requested),
			].map((check) =>
				Effect.catch(check, (error) =>
					Effect.succeed([
						failure(
							"daemon",
							error.message,
							error.command === undefined ? "Run: belfry daemon restart" : `Run: ${error.command}`,
						),
					]),
				),
			),
			{ concurrency: "unbounded" },
		);
		// The same outage can fail several checks with one message.
		const all = checks.flat();
		return [
			daemon,
			...all.filter((check, index) => all.findIndex(({ message }) => message === check.message) === index),
		];
	});
};

const checkHealth = (connection: Connection): Effect.Effect<ReadonlyArray<Check>, QueryFailure> =>
	Effect.map(
		connection.ask((client) => client.health.getHealth(withBody)),
		({ value }) => {
			const reason = value.message === undefined ? "" : ` ${value.message}`;
			if (!value.writerReady) {
				return [failure("storage", `Belfry cannot store telemetry.${reason}`, "Run: belfry daemon restart")];
			}
			if (!value.readsAvailable) {
				return [
					failure("storage", `Belfry cannot read stored telemetry.${reason}`, "Run: belfry daemon restart"),
				];
			}
			return [pass("storage", "Belfry can store and read telemetry.")];
		},
	);

/** Diagnostics about telemetry that Belfry kept. Every other trace or log diagnostic is a refused export. */
const acceptedDiagnosticCodes = new Set(["unknown_service", "truncated_value"]);
const maxDiagnosticPages = 10;

const checkIngestion = (connection: Connection, range: TimeRange): Effect.Effect<ReadonlyArray<Check>, QueryFailure> =>
	Effect.gen(function* () {
		const rejected: Array<Diagnostic> = [];
		let cursor: string | undefined;
		for (let page = 0; page < maxDiagnosticPages; page += 1) {
			const { value } = yield* connection.ask((client) =>
				client.ingestion.listDiagnostics({
					...withBody,
					query: { ...range, limit: 100, ...(cursor === undefined ? {} : { cursor }) },
				}),
			);
			rejected.push(
				...value.items.filter(
					({ code, signal }) =>
						(signal === "traces" || signal === "logs") && !acceptedDiagnosticCodes.has(code),
				),
			);
			cursor = value.nextCursor;
			if (cursor === undefined) break;
		}
		const latest = rejected[0];
		if (latest !== undefined) {
			return [
				warning(
					"ingestion",
					`Belfry rejected ${count(rejected.length, "export")} in this range. Latest, ${formatInstant(latest.timeNs)}: ${describeDiagnostic(latest)}`,
					"Export OTLP over HTTP as protobuf or JSON, within Belfry's size limits.",
				),
			];
		}
		const { value: stats } = yield* connection.ask((client) => client.ingestion.getStats(withBody));
		return [
			pass(
				"ingestion",
				`No export was rejected in this range. Belfry has received ${stats.acceptedTraceRecords.toLocaleString("en-US")} spans and ${stats.acceptedLogRecords.toLocaleString("en-US")} logs in total.`,
			),
		];
	});

const describeDiagnostic = ({ code, message, signal }: Diagnostic): string =>
	`${oneLine(message)} (${signal}, ${code})`;

const checkArrival = (
	connection: Connection,
	range: TimeRange,
	requested: ReadonlyArray<string>,
): Effect.Effect<ReadonlyArray<Check>, QueryFailure> =>
	Effect.gen(function* () {
		const lookbackNs = connection.configuration.query.maxLookbackNs;
		const [seen, retained] = yield* Effect.all([
			connection.services(range),
			connection.services({ fromNs: range.toNs - lookbackNs, toNs: range.toNs }),
		]);
		const unnamed = seen.filter(({ unknownService }) => unknownService);
		const identity =
			unnamed.length === 0
				? []
				: [
						warning(
							"identity",
							`${unnamed.map(received).join(", ")} arrived without a service.name, so Belfry cannot tell which application sent it.`,
							"Set OTEL_SERVICE_NAME, or service.name on the SDK's resource.",
						),
					];

		if (requested.length === 0) {
			const latest = retained[0];
			if (seen.length > 0) {
				return [
					pass(
						"arrival",
						`Received in this range: ${seen.slice(0, 8).map(received).join(", ")}${seen.length > 8 ? `, and ${seen.length - 8} more` : ""}.`,
					),
					...identity,
				];
			}
			return [
				latest === undefined
					? failure(
							"arrival",
							`No Service has sent telemetry in the last ${formatRoughDuration(lookbackNs)}.`,
							setupHint(connection.endpoint),
						)
					: warning(
							"arrival",
							`Nothing arrived in this range. Last received: ${escapeControls(lastSeen(range.toNs)(latest))}.`,
							setupHint(connection.endpoint),
						),
			];
		}

		const selection = selectServices(requested, seen);
		const missing = selection.unmatched.map((name) => {
			const earlier = selectServices([name], retained).summaries[0];
			const others = similarFirst(name, seen)
				.slice(0, 5)
				.map(({ service }) => escapeControls(serviceName(service)));
			return failure(
				"arrival",
				earlier !== undefined
					? `"${name}" sent nothing in this range. Last received: ${escapeControls(lastSeen(range.toNs)(earlier))}.`
					: `No Service named "${name}" has sent telemetry.${others.length === 0 ? " Nothing else arrived in this range either." : ` These arrived in this range: ${others.join(", ")}. The application may be using another name.`}`,
				setupHint(connection.endpoint),
			);
		});
		const arrived = yield* Effect.forEach(selection.summaries, (summary) =>
			checkService(connection, range, summary),
		);
		return [...missing, ...arrived.flat(), ...identity];
	});

const received = ({ logCount, service, spanCount }: ServiceSummary): string =>
	`${escapeControls(serviceName(service))} (${count(spanCount, "span")}, ${count(logCount, "log")})`;

const checkService = (
	connection: Connection,
	range: TimeRange,
	summary: ServiceSummary,
): Effect.Effect<ReadonlyArray<Check>, QueryFailure> =>
	Effect.gen(function* () {
		const name = escapeControls(serviceName(summary.service));
		const checks: Array<Check> = [pass("arrival", `Received in this range: ${received(summary)}.`)];
		if (summary.spanCount === 0) {
			checks.push(
				warning(
					"traces",
					`${name} sent logs but no spans.`,
					"Set up a trace exporter, and check that spans end.",
				),
			);
		}
		if (summary.logCount === 0) {
			checks.push(
				warning(
					"logs",
					`${name} sent spans but no logs.`,
					"To see its logs next to its traces, export them over OTLP from the application's logger.",
				),
			);
		}
		if (summary.spanCount > 0 && summary.logCount > 0) {
			checks.push(yield* checkCorrelation(connection, range, summary.service, name));
		}
		return checks;
	});

const checkCorrelation = (connection: Connection, range: TimeRange, service: ServiceIdentity, name: string) =>
	Effect.map(
		connection.ask((client) =>
			client.logs.searchLogs({
				...withBody,
				payload: { ...range, services: [service], attributes: [], sort: "newest", limit: 100 },
			}),
		),
		({ value }): Check => {
			const linked = value.items.filter(({ traceId }) => traceId !== undefined).length;
			return linked === 0
				? warning(
						"correlation",
						`None of the latest ${count(value.items.length, "log")} from ${name} is linked to a trace.`,
						"Write logs while their span is active, and use a log exporter that records the span context.",
					)
				: pass(
						"correlation",
						`${linked} of the latest ${count(value.items.length, "log")} from ${name} ${linked === 1 ? "is" : "are"} linked to a trace.`,
					);
		},
	);

const checkSkills = ({ daemon }: BelfryConfiguration): Effect.Effect<ReadonlyArray<Check>> =>
	Effect.tryPromise({
		try: () => inspectSkills(daemon.stateDirectory),
		catch: (cause) => new QueryFailure({ code: "skills", message: String(cause) }),
	}).pipe(
		Effect.map((installs): ReadonlyArray<Check> => {
			if (installs.length === 0) return [pass("skills", "Belfry has not installed its skills on this machine.")];
			const outdated = installs.filter(({ state }) => state === "outdated");
			const edited = installs.filter(({ state }) => state === "edited");
			const missing = installs.filter(({ state }) => state === "missing");
			const paths = (found: typeof installs) => found.map(({ path }) => path).join(", ");
			return [
				...(outdated.length === 0
					? []
					: [
							warning(
								"skills",
								`Installed by another Belfry version: ${paths(outdated)}.`,
								"Run: belfry skills update",
							),
						]),
				...(edited.length === 0
					? []
					: [
							warning(
								"skills",
								`Edited since Belfry installed them, so they are not updated: ${paths(edited)}.`,
								"To replace them with this version, run: belfry skills update --force",
							),
						]),
				...(missing.length === 0
					? []
					: [
							warning(
								"skills",
								`No longer where Belfry installed them: ${paths(missing)}.`,
								"To stop tracking them, run: belfry skills update",
							),
						]),
				...(outdated.length + edited.length + missing.length > 0
					? []
					: [pass("skills", `${count(installs.length, "installed skill")} up to date.`)]),
			];
		}),
		Effect.catch((error) =>
			Effect.succeed([warning("skills", error.message, "Install them again with: belfry skills install")]),
		),
	);
