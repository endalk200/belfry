import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import {
	existsSync,
	lstatSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	realpathSync,
	renameSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { createServer } from "node:net";
import { availableParallelism, tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, assert, beforeAll, describe, it } from "@effect/vitest";

/**
 * Runs the real CLI against a real Daemon with its own state, and checks only what a caller sees: standard output,
 * standard error, and the exit code.
 */
const entry = fileURLToPath(new URL("./bin.ts", import.meta.url));
const root = realpathSync(mkdtempSync(join(tmpdir(), "belfry-commands-")));
const startedMs = Date.now();
const ns = (offsetMs = 0): string => (BigInt(startedMs + offsetMs) * 1_000_000n).toString();
const hex = (value: number, length: number): string => value.toString(16).padStart(length, "0");
const traceId = (value: number): string => hex(value, 32);
const spanId = (value: number): string => hex(value, 16);

type Outcome = { readonly code: number | null; readonly stdout: string; readonly stderr: string };
type Environment = Readonly<Record<string, string | undefined>>;

const environmentFor = (name: string, port: number): Environment => ({
	PATH: process.env.PATH,
	HOME: join(root, name, "home"),
	NO_COLOR: "1",
	BELFRY_DAEMON_PORT: String(port),
	BELFRY_STATE_DIRECTORY: join(root, name, "state"),
});

/** Other packages' tests share this machine and have deadlines, so only a few of these processes run at a time. */
const maxProcesses = Math.max(2, Math.floor(availableParallelism() / 3));
const queue: Array<() => void> = [];
let running = 0;

const run = async (args: ReadonlyArray<string>, env: Environment, cwd = root): Promise<Outcome> => {
	// A command that waits is idle, and what it waits for may need the place it would take.
	if (args.includes("--wait")) return start(args, env, cwd);
	if (running >= maxProcesses) await new Promise<void>((resolve) => queue.push(resolve));
	else running += 1;
	try {
		return await start(args, env, cwd);
	} finally {
		const next = queue.shift();
		if (next === undefined) running -= 1;
		else next();
	}
};

const start = (args: ReadonlyArray<string>, env: Environment, cwd: string): Promise<Outcome> =>
	new Promise((resolve, reject) => {
		const child = spawn("bun", ["--conditions=development", "run", entry, ...args], {
			cwd,
			env: env as NodeJS.ProcessEnv,
			stdio: ["ignore", "pipe", "pipe"],
		});
		let stdout = "";
		let stderr = "";
		child.stdout.setEncoding("utf8").on("data", (chunk) => {
			stdout += chunk;
		});
		child.stderr.setEncoding("utf8").on("data", (chunk) => {
			stderr += chunk;
		});
		child.once("error", reject);
		child.once("close", (code) => resolve({ code, stdout, stderr }));
	});

const availablePort = (): Promise<number> =>
	new Promise((resolve, reject) => {
		const server = createServer();
		server.once("error", reject);
		server.listen(0, "127.0.0.1", () => {
			const address = server.address();
			const port = typeof address === "object" && address !== null ? address.port : 0;
			server.close(() => resolve(port));
		});
	});

const attributes = (values: Readonly<Record<string, string>>) =>
	Object.entries(values).map(([key, stringValue]) => ({ key, value: { stringValue } }));

type ServiceName = { readonly name: string; readonly namespace?: string };

const resource = ({ name, namespace }: ServiceName) => ({
	attributes: attributes({
		"service.name": name,
		...(namespace === undefined ? {} : { "service.namespace": namespace }),
		"host.name": "test-host",
	}),
});

type TestSpan = {
	readonly trace: number;
	readonly span: number;
	readonly parent?: number;
	readonly name: string;
	readonly atMs?: number;
	readonly durationMs?: number;
	readonly error?: string;
	readonly exception?: Readonly<Record<string, string>>;
	readonly attributes?: Readonly<Record<string, string>>;
};

const post = async (port: number, path: string, body: unknown): Promise<void> => {
	const response = await fetch(`http://127.0.0.1:${port}${path}`, {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify(body),
	});
	assert.strictEqual(response.status, 200, await response.text());
};

const sendSpans = (port: number, service: ServiceName, spans: ReadonlyArray<TestSpan>): Promise<void> =>
	post(port, "/v1/traces", {
		resourceSpans: [
			{
				resource: resource(service),
				scopeSpans: [
					{
						scope: { name: "test-scope", version: "1.0.0" },
						spans: spans.map((span) => ({
							traceId: traceId(span.trace),
							spanId: spanId(span.span),
							...(span.parent === undefined ? {} : { parentSpanId: spanId(span.parent) }),
							name: span.name,
							kind: 2,
							startTimeUnixNano: ns(span.atMs),
							endTimeUnixNano: ns((span.atMs ?? 0) + (span.durationMs ?? 10)),
							attributes: attributes(span.attributes ?? {}),
							events:
								span.exception === undefined
									? []
									: [
											{
												name: "exception",
												timeUnixNano: ns(span.atMs),
												attributes: attributes(span.exception),
											},
										],
							status: span.error === undefined ? { code: 1 } : { code: 2, message: span.error },
						})),
					},
				],
			},
		],
	});

const sendLogs = (
	port: number,
	service: ServiceName,
	logs: ReadonlyArray<{
		readonly body: string;
		readonly severity: number;
		readonly trace?: number;
		readonly span?: number;
		readonly atMs?: number;
	}>,
): Promise<void> =>
	post(port, "/v1/logs", {
		resourceLogs: [
			{
				resource: resource(service),
				scopeLogs: [
					{
						scope: { name: "test-logger" },
						logRecords: logs.map((log) => ({
							timeUnixNano: ns(log.atMs),
							severityNumber: log.severity,
							body: { stringValue: log.body },
							...(log.trace === undefined ? {} : { traceId: traceId(log.trace) }),
							...(log.span === undefined ? {} : { spanId: spanId(log.span) }),
						})),
					},
				],
			},
		],
	});

/** Runs a command that Belfry printed, the way an agent would paste it. */
const runPrinted = (line: string | undefined, env: Environment): Promise<Outcome> => {
	assert.isDefined(line);
	const words = [...line.trim().matchAll(/'([^']*)'|(\S+)/gu)].map((match) => match[1] ?? match[2] ?? "");
	assert.strictEqual(words[0], "belfry");
	return run(words.slice(1), env);
};

afterAll(() => rmSync(root, { recursive: true, force: true }));

// Concurrent because nearly all of the time is spent waiting for processes to start.
describe.concurrent("telemetry commands", () => {
	let port = 0;
	let env: Environment = {};
	const belfry = (...args: ReadonlyArray<string>) => run(args, env);
	const shop = { name: "checkout", namespace: "shop" };

	beforeAll(async () => {
		port = await availablePort();
		env = environmentFor("main", port);
		mkdirSync(join(root, "main", "home"), { recursive: true });
		const started = await belfry("daemon", "start", "--json");
		assert.strictEqual(started.code, 0, started.stderr);
		await Promise.all([
			sendSpans(port, shop, [
				{ trace: 1, span: 1, name: "POST /checkout", atMs: -5_000, durationMs: 900 },
				{
					trace: 1,
					span: 2,
					parent: 1,
					name: "charge card",
					atMs: -4_900,
					durationMs: 800,
					error: "payment failed",
					exception: {
						"exception.type": "CardError",
						"exception.message": "card declined by issuer",
						"exception.stacktrace": "CardError: card declined by issuer\n    at charge (pay.ts:7)",
					},
					attributes: { "payment.provider": "acme", "log.text": "\u001b[31mred" },
				},
				{ trace: 2, span: 1, name: "POST /checkout", atMs: -4_000, durationMs: 40 },
				{ trace: 3, span: 1, name: "GET /cart", atMs: -3_000, durationMs: 20 },
			]),
			sendSpans(port, { name: "checkout", namespace: "bank" }, [
				{ trace: 4, span: 1, name: "settle", atMs: -2_000, error: "card declined by issuer" },
			]),
			sendLogs(port, shop, [
				{ body: "card declined by issuer\nsecond line", severity: 17, trace: 1, span: 2, atMs: -4_200 },
				{ body: "starting checkout", severity: 9, trace: 1, span: 1, atMs: -4_990 },
				{ body: "cache is cold", severity: 13, atMs: -4_000 },
			]),
		]);
	}, 30_000);

	afterAll(async () => {
		await belfry("daemon", "stop");
	}, 30_000);

	it("lists Services, and groups one failure across its spans and logs", async () => {
		const [services, errors] = await Promise.all([belfry("services"), belfry("errors", "--service", "checkout")]);

		assert.strictEqual(services.code, 0);
		assert.include(services.stdout, "shop/checkout\n  4 spans (1 failed), 3 logs");
		assert.strictEqual(errors.code, 0);
		assert.include(errors.stdout, "2 distinct errors");
		assert.include(
			errors.stdout,
			"ERROR shop/checkout · CardError: card declined by issuer\n  1 span and 1 log in 1 trace",
		);
		assert.include(errors.stdout, `latest: belfry trace ${traceId(1)}`);
		assert.include(errors.stdout, "ERROR bank/checkout · card declined by issuer");
		assert.include(errors.stdout, `Open in the browser: http://127.0.0.1:${port}/traces?`);
	});

	it("selects every Service that shares a name, and one of them by its full name", async () => {
		const [both, one] = await Promise.all([
			belfry("errors", "--service", "checkout"),
			belfry("errors", "--service", "bank/checkout"),
		]);

		assert.include(both.stdout, "2 distinct errors");
		assert.include(both.stdout, "bank/checkout, shop/checkout");
		assert.include(one.stdout, "1 distinct error ");
		assert.notInclude(one.stdout, "shop/checkout");
	});

	it("filters traces and logs", async () => {
		const traces = async (...args: ReadonlyArray<string>) =>
			[...(await belfry("traces", ...args)).stdout.matchAll(/trace ([0-9a-f]{32})/gu)].map((match) => match[1]);
		const [byException, byDuration, byStatus, byAttribute, slowest, warnings, byTrace] = await Promise.all([
			traces("--text", "card declined", "--service", "shop/checkout"),
			traces("--min-duration", "500ms", "--service", "checkout"),
			traces("--status", "ok", "--operation", "cart"),
			traces("--attribute", "payment.provider~=acm"),
			traces("--sort", "slowest", "--limit", "1", "--service", "checkout"),
			belfry("logs", "--severity", "warn", "--max-severity", "warn"),
			belfry("logs", "--trace", traceId(1), "--sort", "oldest"),
		]);

		assert.deepStrictEqual(byException, [traceId(1)]);
		assert.deepStrictEqual(byDuration, [traceId(1)]);
		assert.deepStrictEqual(byStatus, [traceId(3)]);
		assert.deepStrictEqual(byAttribute, [traceId(1)]);
		assert.deepStrictEqual(slowest, [traceId(1)]);
		assert.include(warnings.stdout, "1 log ");
		assert.include(warnings.stdout, "WARN shop/checkout · cache is cold");
		assert.isBelow(
			byTrace.stdout.indexOf("starting checkout"),
			byTrace.stdout.indexOf("card declined by issuer …"),
		);
	});

	it("shows a trace with its failure, span tree, logs, and shared context once", async () => {
		const { code, stdout } = await belfry("trace", traceId(1).toUpperCase());

		assert.strictEqual(code, 0);
		assert.include(stdout, `ERROR trace ${traceId(1)}\nPOST /checkout · 900 ms`);
		assert.include(
			stdout,
			"exception: CardError: card declined by issuer\n      CardError: card declined by issuer\n      at charge (pay.ts:7)",
		);
		assert.match(stdout, /\+100 ms {2}800 ms {4}ERROR charge card · span 0{15}2 · 1 log/u);
		assert.match(stdout, /\+10\.0? ?ms|\+10 ms {3}INFO {3}shop\/checkout · starting checkout/u);
		assert.strictEqual(stdout.split("host.name=test-host").length, 2);
		assert.include(stdout, `/traces/${traceId(1)}?`);
	});

	it("shows one span and one log in full, with control characters made visible", async () => {
		const logs = await belfry("logs", "--text", "card declined");
		const logId = logs.stdout.match(/ log ([0-9a-f-]{36})/u)?.[1] ?? "";
		const [span, log] = await Promise.all([belfry("span", traceId(1), spanId(2)), belfry("log", logId)]);

		assert.include(span.stdout, "payment.provider: acme");
		assert.include(span.stdout, "log.text: \\u001b[31mred");
		assert.notInclude(span.stdout, "\u001b");
		assert.include(
			span.stdout,
			"exception.stacktrace: CardError: card declined by issuer\n          at charge (pay.ts:7)",
		);
		assert.include(log.stdout, "Body:\n  card declined by issuer\n  second line");
		assert.include(log.stdout, `Whole trace: belfry trace ${traceId(1)}`);
	});

	it("lists attributes that can be filtered, and their values", async () => {
		const [keys, values] = await Promise.all([belfry("attributes"), belfry("attributes", "payment.provider")]);

		assert.include(keys.stdout, "payment.provider · 1 span");
		assert.include(values.stdout, "acme · 1 span");
	});

	it("says when results are cut off, and prints a command that continues them", async () => {
		const first = await belfry("traces", "--limit", "3", "--service", "checkout", "--service", "shop/checkout");
		const second = await runPrinted(first.stdout.split("Next page:\n")[1]?.split("\n")[0], env);

		assert.include(first.stdout, "3 traces, with more available");
		assert.strictEqual(second.code, 0, second.stderr);
		assert.include(second.stdout, "1 trace ");
		assert.include(second.stdout, traceId(1));
	});

	it("prints exactly what the Query API returned as JSON", async () => {
		const [trace, errors] = await Promise.all([
			belfry("trace", traceId(1), "--json"),
			belfry("errors", "--service", "checkout", "--json"),
		]);
		const response = await fetch(`http://127.0.0.1:${port}/api/traces/${traceId(1)}`);

		assert.strictEqual(trace.stdout, `${await response.text()}\n`);
		assert.strictEqual(trace.stderr, "");
		const page = JSON.parse(errors.stdout) as { items: Array<{ message: string; latest: { traceId: string } }> };
		assert.deepStrictEqual(
			page.items.map(({ latest }) => latest.traceId),
			[traceId(4), traceId(1)],
		);
	});

	it("explains an empty result instead of letting it look like success", async () => {
		const [unknown, quiet, healthy] = await Promise.all([
			belfry("traces", "--service", "check"),
			belfry("errors", "--service", "shop/checkout", "--since", "1ms"),
			belfry("errors", "--since", "5m", "--until", "4m"),
		]);

		assert.strictEqual(unknown.code, 0);
		assert.include(unknown.stdout, "No traces matched.");
		assert.include(unknown.stdout, 'No Service matches "check". Known Services: ');
		assert.include(unknown.stdout, "belfry doctor --service check");
		assert.include(
			quiet.stdout,
			'Nothing arrived from "shop/checkout" in this range, so this does not show that the operation succeeded.',
		);
		assert.include(quiet.stdout, '"shop/checkout" last sent telemetry earlier: shop/checkout');
		assert.include(healthy.stdout, "No errors were recorded.");
	});

	it("waits for telemetry from a Service it has not seen, and exits with code 3 when none comes", async () => {
		const waiting = belfry("traces", "--service", "late", "--since", "5s", "--wait", "15s");
		await new Promise((resolve) => setTimeout(resolve, 1_500));
		await sendSpans(port, { name: "late" }, [
			{ trace: 9, span: 1, name: "late arrival", atMs: Date.now() - startedMs },
		]);
		const [found, missed] = await Promise.all([
			waiting,
			belfry("traces", "--service", "never", "--wait", "300ms", "--json"),
		]);

		assert.strictEqual(found.code, 0, found.stdout);
		assert.include(found.stdout, "late arrival");
		assert.strictEqual(missed.code, 3);
		assert.deepStrictEqual((JSON.parse(missed.stdout) as { items: Array<unknown> }).items, []);
		assert.include(missed.stderr, "Waited 0 s for a match.");
	});

	it("shows errors that a trace logged late, and says which failing spans it could not load", async () => {
		await Promise.all([
			sendLogs(port, { name: "chatty" }, [
				...Array.from({ length: 149 }, (_, index) => ({
					body: `step ${index}`,
					severity: 9,
					trace: 20,
					atMs: index,
				})),
				{ body: "ran out of disk", severity: 21, trace: 20, atMs: 500 },
			]),
			sendSpans(port, { name: "chatty" }, [
				...Array.from({ length: 510 }, (_, index) => ({
					trace: 20,
					span: index + 1,
					name: "step",
					atMs: index,
				})),
				{ trace: 20, span: 600, name: "last step", atMs: 600, error: "gave up" },
			]),
		]);
		const [trace, errors] = await Promise.all([
			belfry("trace", traceId(20)),
			belfry("errors", "--service", "chatty", "--since", ns(-1), "--until", ns(1_000)),
		]);

		assert.include(trace.stdout, "FATAL  chatty · ran out of disk");
		assert.include(trace.stdout, "20 of 101+, choosing warnings and errors first");
		assert.include(trace.stdout, "1 failing span not shown");
		assert.include(errors.stdout, `belfry span ${traceId(20)} ${spanId(600)}`);
	});

	it("offers a log whose trace never arrived, and explains a filter that cannot match", async () => {
		await sendLogs(port, { name: "untraced" }, [{ body: "orphaned failure", severity: 17, trace: 30 }]);
		await sendSpans(port, { name: "untraced" }, [
			{ trace: 31, span: 1, name: "find order", attributes: { "order.id": "42", "order.kind": "gift" } },
		]);
		const [errors, unindexed, indexed] = await Promise.all([
			belfry("errors", "--service", "untraced"),
			belfry("traces", "--attribute", "order.id=42"),
			belfry("traces", "--attribute", "order.kind=letter"),
		]);

		assert.match(errors.stdout, /latest: belfry trace 0{30}1e · belfry log [0-9a-f-]{36}/u);
		assert.include(unindexed.stdout, 'No span in this range can be filtered by "order.id"');
		assert.include(indexed.stdout, "No traces matched.");
		assert.notInclude(indexed.stdout, "can be filtered by");
	});

	it("blames the input, not the Daemon, for input it cannot send", async () => {
		const outcomes = await Promise.all([
			belfry("traces", "--text", "x".repeat(4_097)),
			belfry("traces", "--attribute", " =1"),
			belfry("logs", ...Array.from({ length: 33 }, () => ["--attribute", "a=b"]).flat()),
			belfry("errors", "--service", ""),
			belfry("log", " "),
			belfry("attributes", "--prefix", "x".repeat(513)),
		]);
		for (const { code, stderr } of outcomes) {
			assert.strictEqual(code, 1);
			assert.notInclude(stderr, "Daemon", stderr);
		}
		assert.include(outcomes[0]?.stderr, "--text can have at most 4,096 characters");
	});

	it("finds a trace's new logs while waiting, although its range is as long as a query allows", async () => {
		// Stamped ahead of the clock, so the command always starts before the time of the log it has to find.
		await sendLogs(port, { name: "slow-logger" }, [
			{ body: "written during the wait", severity: 9, trace: 40, atMs: Date.now() - startedMs + 6_000 },
		]);
		const waiting = belfry("logs", "--trace", traceId(40), "--wait", "20s");
		const { code, stdout } = await waiting;

		assert.strictEqual(code, 0, stdout);
		assert.include(stdout, "written during the wait");
	});

	it("reports mistakes briefly, and as JSON when asked", async () => {
		const outcomes = await Promise.all([
			belfry("traces", "--since", "yesterday"),
			belfry("traces", "--since", "30d"),
			belfry("traces", "--wait", "1s", "--until", "1m"),
			belfry("logs", "--severity", "loud"),
			belfry("trace", traceId(77), "--json"),
			belfry("traces", "--bogus"),
			belfry("traces", "--json", "--limit", "abc"),
		]);
		const [badTime, tooLong, conflict, badSeverity, missing, badFlag, badJson] = outcomes;

		assert.deepStrictEqual(
			outcomes.map(({ code }) => code),
			[1, 1, 1, 1, 1, 1, 1],
		);
		assert.include(badTime?.stderr, 'but got "yesterday"');
		assert.include(tooLong?.stderr, "at most 7 days");
		assert.include(conflict?.stderr, "--wait looks for new telemetry");
		assert.include(badSeverity?.stderr, "--severity needs");
		assert.strictEqual(missing?.stdout, "");
		assert.strictEqual((JSON.parse(missing?.stderr ?? "") as { error: { code: string } }).error.code, "not_found");
		assert.include(badFlag?.stderr, "Unrecognized flag: --bogus");
		assert.notInclude(badFlag?.stderr, "Unexpected Belfry failure");
		assert.strictEqual(badJson?.stdout, "");
		assert.include((JSON.parse(badJson?.stderr ?? "") as { error: { message: string } }).error.message, "abc");
	});

	it("diagnoses what a Service sent, and what it did not", async () => {
		const [connected, absent, shell, noEndpoint, overridden] = await Promise.all([
			belfry("doctor", "--service", "shop/checkout"),
			belfry("doctor", "--service", "absent", "--json"),
			run(["doctor"], {
				...env,
				OTEL_EXPORTER_OTLP_ENDPOINT: "http://localhost:4317",
				OTEL_EXPORTER_OTLP_PROTOCOL: "grpc",
			}),
			run(["doctor"], { ...env, OTEL_TRACES_EXPORTER: "otlp" }),
			run(["doctor"], {
				...env,
				OTEL_EXPORTER_OTLP_ENDPOINT: "http://localhost:4317",
				OTEL_EXPORTER_OTLP_PROTOCOL: "grpc",
				...Object.fromEntries(
					["TRACES", "LOGS"].flatMap((signal) => [
						[
							`OTEL_EXPORTER_OTLP_${signal}_ENDPOINT`,
							`http://localhost:${port}/v1/${signal.toLowerCase()}`,
						],
						[`OTEL_EXPORTER_OTLP_${signal}_PROTOCOL`, "http/protobuf"],
					]),
				),
			}),
		]);

		assert.strictEqual(connected.code, 0, connected.stdout);
		assert.include(connected.stdout, "2 of the latest 3 logs from shop/checkout are linked to a trace");
		assert.strictEqual(absent.code, 1);
		const report = JSON.parse(absent.stdout) as { status: string; checks: Array<{ name: string; status: string }> };
		assert.strictEqual(report.status, "failure");
		assert.deepStrictEqual(
			report.checks.filter(({ status }) => status === "failure").map(({ name }) => name),
			["arrival"],
		);
		assert.strictEqual(shell.code, 0);
		assert.include(shell.stdout, "OTEL_EXPORTER_OTLP_ENDPOINT is http://localhost:4317");
		assert.include(shell.stdout, "OTEL_EXPORTER_OTLP_PROTOCOL is grpc");
		assert.include(noEndpoint.stdout, "so SDKs send to http://localhost:4318");
		assert.include(overridden.stdout, "The OTLP variables in this shell fit Belfry");
	});

	it("reports refused exports, but not notes about telemetry it kept", async () => {
		const before = await belfry("doctor");
		assert.include(before.stdout, "No export was rejected in this range");
		await fetch(`http://127.0.0.1:${port}/v1/traces`, {
			method: "POST",
			headers: { "content-type": "text/plain" },
			body: "not otlp",
		});
		let after = await belfry("doctor");
		for (let attempt = 0; attempt < 5 && !after.stdout.includes("rejected 1 export"); attempt += 1) {
			after = await belfry("doctor");
		}
		assert.include(after.stdout, "Belfry rejected 1 export in this range");
	});
}, 60_000);

describe.concurrent("Daemon handling", () => {
	it("starts a stopped Daemon once for simultaneous commands, and says what was missed", async () => {
		const env = environmentFor("stopped", await availablePort());
		try {
			const doctor = await run(["doctor"], env);
			assert.strictEqual(doctor.code, 1);
			assert.include(doctor.stdout, "Run: belfry daemon start");

			const outcomes = await Promise.all([run(["services"], env), run(["errors"], env)]);
			assert.deepStrictEqual(
				outcomes.map(({ code }) => code),
				[0, 0],
				outcomes.map(({ stderr }) => stderr).join("\n"),
			);
			assert.strictEqual(outcomes.filter(({ stderr }) => stderr.includes("was not received")).length, 1);
			assert.include(outcomes[0]?.stdout, "No Service has sent telemetry in the last 7 days.");
		} finally {
			await run(["daemon", "stop"], env);
		}
	}, 60_000);

	it("uses a Daemon of another version without replacing it, and explains what that one cannot do", async () => {
		const port = await availablePort();
		const env = environmentFor("other-version", port);
		const stateDirectory = join(root, "other-version", "state");
		mkdirSync(stateDirectory, { recursive: true });
		const daemon = spawn("bun", ["-e", olderDaemon, stateDirectory, String(port)], {
			stdio: ["ignore", "pipe", "inherit"],
		});
		try {
			await new Promise((resolve) => daemon.stdout.once("data", resolve));
			const [services, errors] = await Promise.all([run(["services"], env), run(["errors", "--json"], env)]);

			assert.strictEqual(services.code, 0, services.stderr);
			assert.include(services.stdout, "from-older-daemon");
			assert.strictEqual(errors.code, 1);
			const { error } = JSON.parse(errors.stderr) as { error: Record<string, string> };
			assert.strictEqual(error.code, "daemon_incompatible");
			assert.include(error.message, "Belfry 0.0.1");
			assert.strictEqual(error.command, "belfry daemon restart");
			assert.isNull(daemon.exitCode);
		} finally {
			daemon.kill("SIGKILL");
		}
	}, 60_000);
});

/** Answers health and Services like an earlier release, and nothing that was added since. */
const olderDaemon = `
const [stateDirectory, port] = process.argv.slice(1);
const identity = { pid: process.pid, startedAt: Date.now(), nonce: "older", endpoint: "http://127.0.0.1:" + port, serviceVersion: "0.0.1" };
Bun.serve({ hostname: "127.0.0.1", port: Number(port), fetch(request) {
	const { pathname } = new URL(request.url);
	if (pathname === "/api/health") return Response.json({ status: "ok", live: true, migrationReady: true, writerReady: true, readsAvailable: true, queueDepth: 0, queueBytes: "0", databaseSizeBytes: "0", storageSizeBytes: "0", walSizeBytes: "0", daemon: identity });
	if (pathname === "/api/services") return Response.json({ items: [{ service: { name: "from-older-daemon" }, firstSeenNs: "1", lastSeenNs: "2", spanCount: 1, logCount: 0, errorCount: 0, unknownService: false }], bounds: { fromNs: "0", toNs: "3", limit: 100 }, truncated: false });
	return new Response("Not found", { status: 404 });
} });
await Bun.write(stateDirectory + "/daemon.json", JSON.stringify({ version: 2, ...identity }));
console.log("ready");
`;

describe.concurrent("skill installation", () => {
	const install = async (name: string, files: (directory: string) => void = () => {}) => {
		const directory = join(root, "skills", name);
		mkdirSync(join(directory, "repository", ".git"), { recursive: true });
		mkdirSync(join(directory, "repository", "packages", "app"), { recursive: true });
		files(directory);
		const env = environmentFor(join("skills", name), 1);
		return {
			directory,
			home: join(directory, "home"),
			skills: (...args: ReadonlyArray<string>) =>
				run(["skills", ...args], env, join(directory, "repository", "packages", "app")),
			doctor: () => run(["doctor"], env),
		};
	};
	const skillFile = (...path: ReadonlyArray<string>) => join(...path, "belfry-debug", "SKILL.md");

	it("installs for each agent at the root of the project, or in the home directory", async () => {
		const { directory, home, skills } = await install("locations");
		const project = await skills(
			"install",
			"--agent",
			"claude",
			"--agent",
			"codex",
			"--agent",
			"opencode",
			"--project",
		);
		const global = await skills("install", "--agent", "codex", "--agent", "opencode", "--global");

		assert.strictEqual(project.code, 0, project.stderr);
		assert.strictEqual(project.stdout.match(/^Installed/gmu)?.length, 4);
		assert.isTrue(existsSync(skillFile(directory, "repository", ".claude", "skills")));
		assert.isTrue(existsSync(skillFile(directory, "repository", ".agents", "skills")));
		assert.strictEqual(global.stdout.match(/^Installed/gmu)?.length, 2);
		assert.isTrue(existsSync(skillFile(home, ".agents", "skills")));
		assert.isFalse(existsSync(join(home, ".claude")));
	}, 30_000);

	it("follows links, and writes one copy when two agents lead to the same folder", async () => {
		const { directory, home, skills } = await install("links", (path) => {
			mkdirSync(join(path, "dotfiles", "skills"), { recursive: true });
			mkdirSync(join(path, "home", ".claude"), { recursive: true });
			mkdirSync(join(path, "home", ".agents"), { recursive: true });
			symlinkSync(join(path, "dotfiles", "skills"), join(path, "home", ".claude", "skills"));
			symlinkSync(join(path, "dotfiles", "skills"), join(path, "home", ".agents", "skills"));
			symlinkSync(join(path, "nowhere"), join(path, "broken"));
		});
		const linked = await skills("install", "--agent", "claude", "--agent", "codex", "--global");
		const broken = await skills("install", "--directory", join(directory, "broken"));

		assert.strictEqual(linked.stdout.match(/^Installed/gmu)?.length, 2);
		assert.include(linked.stdout, join(directory, "dotfiles", "skills", "belfry-debug"));
		assert.strictEqual(realpathSync(join(home, ".claude", "skills")), join(directory, "dotfiles", "skills"));
		assert.strictEqual(broken.code, 1);
		assert.include(broken.stderr, "is a broken link");
	}, 30_000);

	it("updates what it installed, and keeps edited or foreign copies unless forced", async () => {
		const { directory, skills, doctor } = await install("updates", (path) => {
			mkdirSync(join(path, "foreign", "belfry-debug"), { recursive: true });
			writeFileSync(join(path, "foreign", "belfry-debug", "SKILL.md"), "someone else's");
		});
		const custom = join(directory, "custom");
		await skills("install", "--directory", custom);
		const original = readFileSync(skillFile(custom), "utf8");
		writeFileSync(skillFile(custom), "my edit");

		const [diagnosis, kept, foreign] = await Promise.all([
			doctor(),
			skills("update"),
			skills("install", "--directory", join(directory, "foreign")),
		]);
		assert.include(diagnosis.stdout, "Edited since Belfry installed them");
		assert.include(kept.stdout, "because it was edited");
		assert.strictEqual(readFileSync(skillFile(custom), "utf8"), "my edit");
		assert.strictEqual(foreign.code, 1);
		assert.include(foreign.stdout, "because Belfry did not install it");
		assert.strictEqual(readFileSync(skillFile(directory, "foreign"), "utf8"), "someone else's");

		const forced = await skills("update", "--force");
		assert.include(forced.stdout, "Updated belfry-debug");
		assert.strictEqual(readFileSync(skillFile(custom), "utf8"), original);

		// What a later Belfry finds: an untouched copy whose recorded fingerprint is not the current one.
		const records = join(directory, "state", "skills");
		writeFileSync(skillFile(custom), "an earlier release");
		const earlier = createHash("sha256")
			.update("SKILL.md\0" + "18\0")
			.update("an earlier release")
			.digest("hex");
		for (const name of readdirSync(records)) {
			const record = JSON.parse(readFileSync(join(records, name), "utf8")) as Record<string, string>;
			if (record.skill !== "belfry-debug") continue;
			writeFileSync(join(records, name), JSON.stringify({ ...record, fingerprint: earlier }));
		}
		assert.include((await doctor()).stdout, "Installed by another Belfry version");
		assert.include((await skills("update")).stdout, "Updated belfry-debug");
		assert.strictEqual(readFileSync(skillFile(custom), "utf8"), original);
	}, 60_000);

	it("follows a skill that was moved and linked back, and keeps records of simultaneous installs", async () => {
		const { directory, skills } = await install("moves");
		const names = ["one", "two", "three"];
		await Promise.all(names.map((name) => skills("install", "--directory", join(directory, name))));
		assert.strictEqual(readdirSync(join(directory, "state", "skills")).length, names.length * 2);

		const linked = join(directory, "one", "belfry-debug");
		const moved = join(directory, "dotfiles");
		renameSync(linked, moved);
		symlinkSync(moved, linked);
		writeFileSync(join(moved, "SKILL.md"), "stale");
		const updated = await skills("update", "--force");

		assert.include(updated.stdout, `Updated belfry-debug in ${moved}`);
		assert.isTrue(lstatSync(linked).isSymbolicLink());
		assert.notStrictEqual(readFileSync(join(moved, "SKILL.md"), "utf8"), "stale");
	}, 60_000);

	it("names the missing flags when it cannot ask", async () => {
		const { skills } = await install("choices");
		const [nothing, conflict] = await Promise.all([
			skills("install"),
			skills("install", "--global", "--project", "--agent", "claude"),
		]);

		assert.strictEqual(nothing.code, 1);
		assert.include(nothing.stderr, "belfry skills install --agent claude --project");
		assert.include(conflict.stderr, "Choose one of --global, --project, and --directory.");
	}, 30_000);
});
