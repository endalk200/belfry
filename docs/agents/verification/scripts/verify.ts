#!/usr/bin/env bun
/**
 * Runs and drives a disposable Belfry instance. See ../README.md for the runbook.
 *
 *   verify.ts <run> launch [--empty] [--no-browser]
 *   verify.ts <run> doctor | endpoint | bin | cleanup
 *   verify.ts <run> belfry [args...]
 *   verify.ts <run> api <METHOD> <path> [json]
 *   verify.ts <run> fixture | seed [--days N] [--live]
 *   verify.ts <run> browser <action> [target flags]
 *   verify.ts <run> browser steps < file-with-one-action-per-line
 *
 * Each run has its own copy of the build, HOME, state directory, port, and Chrome, so runs never share state with each
 * other or with the machine-wide Daemon.
 */
import { appendFileSync, existsSync, readFileSync, realpathSync } from "node:fs";
import { chmod, cp, mkdir, mkdtemp, readdir, rename, rm, symlink, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { chromium, type Locator, type Page } from "@playwright/test";

type RunRecord = {
	readonly run: string;
	readonly commit: string;
	readonly sources: string;
	readonly scratch: string;
	readonly bun: string;
	readonly port: number;
	readonly endpoint: string;
	readonly seeded: boolean;
	/** Absent in records written before a run could go without Chrome. */
	readonly browser?: boolean;
	readonly launchedAt: string;
	readonly cleanedUpAt?: string;
};

const repoRoot = resolve(import.meta.dir, "../../../..");
const scratchPrefix = "belfry-verify-";
const fixtureTraceId = "1".repeat(32);
const waitMs = 6_000;

class Failure extends Error {}

const [run = "", command = "", ...rest] = process.argv.slice(2);
if (!/^[a-z0-9][a-z0-9-]{0,40}$/u.test(run) || command === "") {
	console.error("Usage: verify.ts <run> <command> [args...]. <run> is a short name such as search-fix.");
	process.exit(2);
}
const evidence = join(repoRoot, ".verification", run);
const recordPath = join(evidence, "run.json");
const transcriptPath = join(evidence, "transcript.log");
const quoted = [command, ...rest].map((arg) => (/^[\w@%+=:,./-]+$/u.test(arg) ? arg : `'${arg}'`)).join(" ");
const heading = `\n$ verify.ts ${run} ${quoted}\n`;

const out = (text: string): void => {
	console.log(text);
	transcribe(`${text}\n`);
};
const transcribe = (text: string): void => {
	if (existsSync(evidence)) appendFileSync(transcriptPath, text);
};

// ---------------------------------------------------------------------------------------------------------------------
// Run record and processes

const readRecord = (): RunRecord => {
	if (!existsSync(recordPath))
		throw new Failure(`Run "${run}" does not exist. Start it with: verify.ts ${run} launch`);
	return JSON.parse(readFileSync(recordPath, "utf8")) as RunRecord;
};
const activeRecord = (): RunRecord => {
	const record = readRecord();
	if (record.cleanedUpAt !== undefined) throw new Failure(`Run "${run}" was cleaned up. Launch a new run name.`);
	return record;
};
const writeRecord = (record: RunRecord): Promise<void> =>
	writeFile(recordPath, `${JSON.stringify(record, undefined, 2)}\n`);

/** Only an allowlist crosses over: a stray BELFRY_* or OTEL_* variable could point the run at the real Store. */
const isolatedEnvironment = ({ scratch, port }: RunRecord): Record<string, string> => ({
	PATH: `${join(scratch, "bin")}:${process.env.PATH ?? ""}`,
	HOME: join(scratch, "home"),
	TMPDIR: tmpdir(),
	BELFRY_DAEMON_PORT: String(port),
	BELFRY_STATE_DIRECTORY: join(scratch, "state"),
});

const belfryCommand = (record: RunRecord, args: ReadonlyArray<string>) => [
	record.bun,
	join(record.scratch, "app", "bin.js"),
	...args,
];

/**
 * A `belfry` for software under test, such as a coding agent, to find on its PATH. Only the CLI gets the run's HOME, so
 * the caller keeps its own login while `belfry skills install --global` still cannot reach the developer's skills.
 */
const writeCommand = async (record: RunRecord): Promise<void> => {
	const { PATH: _path, ...confined } = isolatedEnvironment(record);
	const quote = (text: string) => `'${text.replaceAll("'", "'\\''")}'`;
	const assignments = Object.entries(confined).map(([name, value]) => `${name}=${quote(value)}`);
	const path = join(record.scratch, "bin", "belfry");
	await writeFile(
		path,
		`#!/bin/sh\nunset BELFRY_CONFIG_PATH BELFRY_DAEMON_HOST BELFRY_DATABASE_PATH BELFRY_TELEMETRY BELFRY_OTLP_ENDPOINT\n${assignments.join(" ")} exec ${belfryCommand(record, []).map(quote).join(" ")} "$@"\n`,
	);
	await chmod(path, 0o755);
};

/** Echo a child's output as it arrives, keep it in the transcript, and pass on signals so nothing is orphaned. */
const stream = async (argv: ReadonlyArray<string>, cwd: string, env: Record<string, string | undefined>) => {
	const child = Bun.spawn([...argv], { cwd, env, stdin: "ignore", stdout: "pipe", stderr: "pipe" });
	const forward = (signal: NodeJS.Signals) => child.kill(signal);
	process.on("SIGINT", forward).on("SIGTERM", forward);
	const tee = async (source: ReadableStream<Uint8Array>, target: NodeJS.WriteStream) => {
		const decoder = new TextDecoder();
		for await (const chunk of source) {
			target.write(chunk);
			transcribe(decoder.decode(chunk, { stream: true }));
		}
	};
	await Promise.all([tee(child.stdout, process.stdout), tee(child.stderr, process.stderr)]);
	const exitCode = await child.exited;
	process.off("SIGINT", forward).off("SIGTERM", forward);
	return exitCode;
};

const capture = async (argv: ReadonlyArray<string>, env?: Record<string, string>, cwd = repoRoot) => {
	const child = Bun.spawn([...argv], { cwd, env: env ?? process.env, stdout: "pipe", stderr: "pipe" });
	const [stdout, stderr] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text()]);
	return { exitCode: await child.exited, stdout, stderr };
};
const mustRun = async (argv: ReadonlyArray<string>, env?: Record<string, string>, cwd?: string): Promise<string> => {
	const result = await capture(argv, env, cwd);
	if (result.exitCode !== 0) throw new Failure(`${argv.join(" ")} failed:\n${result.stdout}${result.stderr}`);
	return result.stdout.trim();
};

/** Processes that are this run's Daemon, seeder, or Chrome. Merely mentioning the scratch path, as a shell might, is not enough. */
const runProcesses = async (record: RunRecord): Promise<ReadonlyArray<{ pid: number; command: string }>> =>
	(await mustRun(["ps", "-axww", "-o", "pid=,command="]))
		.split("\n")
		.map((line) => line.trim().match(/^(\d+) (.*)$/u))
		.flatMap((match) => (match === null ? [] : [{ pid: Number(match[1]), command: match[2] ?? "" }]))
		.filter(({ command }) => {
			const started = [belfryCommand(record, []), [record.bun, seederPath(record)]];
			if (started.some((argv) => command.startsWith(`${argv.join(" ")} `))) return true;
			const [executable = "", ...flags] = command.split(" --");
			return existsSync(executable) && flags.includes(`user-data-dir=${join(record.scratch, "chrome")}`);
		});

const poll = async <A>(limitMs: number, attempt: () => Promise<A | undefined>): Promise<A | undefined> => {
	const deadline = Date.now() + limitMs;
	for (;;) {
		const result = await attempt();
		if (result !== undefined || Date.now() > deadline) return result;
		await Bun.sleep(100);
	}
};

/** Everything that the build reads, and so everything that can make a running build out of date. */
const listSources = async (): Promise<ReadonlyArray<string>> => {
	const listed = await mustRun([
		"git",
		...["ls-files", "--cached", "--others", "--exclude-standard", "--"],
		...["apps", "packages", "scripts", "skills", "package.json", "bun.lock", "turbo.json"],
	]);
	return [...new Set(listed.split("\n"))].filter((path) => existsSync(join(repoRoot, path))).sort();
};
const hashSources = (root: string, paths: ReadonlyArray<string>): string => {
	const hasher = new Bun.CryptoHasher("sha256");
	for (const path of paths) {
		if (/\.test\.ts$|\/e2e\//u.test(path)) continue;
		hasher.update(`${path}\0`).update(readFileSync(join(root, path)));
	}
	return hasher.digest("hex").slice(0, 16);
};

/**
 * Builds a snapshot of the sources instead of the checkout. The checkout's dist directories belong to the developer: a
 * Daemon started from source serves them, and concurrent launches would overwrite each other's output there.
 */
const buildSnapshot = async (scratch: string): Promise<string> => {
	if (!existsSync(join(repoRoot, "node_modules")))
		throw new Failure("Dependencies are missing. Run: bun install --frozen-lockfile");
	const snapshot = join(scratch, "src");
	const paths = await listSources();
	await Promise.all(paths.map((path) => cp(join(repoRoot, path), join(snapshot, path))));
	const packages = paths.flatMap((path) => (/^([^/]+\/)?[^/]+\/package\.json$/u.test(path) ? [dirname(path)] : []));
	// Workspace links are relative, so copied links lead to the snapshot's own packages.
	await Promise.all(
		packages.map(async (path) => {
			const modules = join(repoRoot, path, "node_modules");
			if (!existsSync(modules)) return;
			await cp(modules, join(snapshot, path, "node_modules"), {
				recursive: true,
				verbatimSymlinks: true,
				filter: (source) => !basename(source).startsWith(".vite"),
			});
		}),
	);
	await symlink(join(repoRoot, "node_modules"), join(snapshot, "node_modules"));
	// Taken before the build, which can regenerate a tracked file and so differ from an up-to-date checkout.
	const sources = hashSources(snapshot, paths);
	await mustRun([process.execPath, "run", "build"], undefined, snapshot);
	await rename(join(snapshot, "apps", "cli", "dist"), join(scratch, "app"));
	await rename(join(snapshot, "scripts", "seed-telemetry.ts"), seederPath({ scratch }));
	await rm(snapshot, { recursive: true, force: true });
	return sources;
};

// ---------------------------------------------------------------------------------------------------------------------
// Lifecycle

const freePort = (): Promise<number> =>
	new Promise((resolvePort, reject) => {
		const server = createServer();
		server.once("error", reject);
		server.listen(0, "127.0.0.1", () => {
			const address = server.address();
			const port = typeof address === "object" && address !== null ? address.port : 0;
			server.close(() => resolvePort(port));
		});
	});

const chromePath = (): string => {
	const found = [
		"/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
		"/opt/google/chrome/chrome",
		"/usr/bin/google-chrome",
		"/usr/bin/chromium",
		chromium.executablePath(),
	].find((path) => existsSync(path));
	if (found === undefined)
		throw new Failure("Chrome was not found. Install it, or run: bunx playwright install chromium.");
	return found;
};

const startChrome = async (record: RunRecord): Promise<void> => {
	const profile = join(record.scratch, "chrome");
	const log = Bun.file(join(record.scratch, "chrome.log"));
	const child = Bun.spawn(
		[
			chromePath(),
			"--headless=new",
			"--remote-debugging-port=0",
			`--user-data-dir=${profile}`,
			"--window-size=1440,1000",
			"--no-first-run",
			"--no-default-browser-check",
			"--disable-background-networking",
			"--disable-component-update",
			"--disable-sync",
			"--use-mock-keychain",
			"--password-store=basic",
			// Chrome refuses to start as root with its sandbox, which is how most Linux containers run.
			...(process.platform === "linux" && process.getuid?.() === 0 ? ["--no-sandbox"] : []),
			"about:blank",
		],
		{ stdin: "ignore", stdout: "ignore", stderr: log, detached: true },
	);
	child.unref();
	const ready = await poll(waitMs, async () => (await chromeSocket(record)) ?? undefined);
	if (ready === undefined) throw new Failure(`Chrome did not open its debugging port:\n${await log.text()}`);
};

const chromeSocket = async ({ scratch }: RunRecord): Promise<string | undefined> => {
	const file = Bun.file(join(scratch, "chrome", "DevToolsActivePort"));
	if (!(await file.exists())) return undefined;
	const [port, path] = (await file.text()).trim().split("\n");
	if (port === undefined || path === undefined) return undefined;
	const alive = await fetch(`http://127.0.0.1:${port}/json/version`).then(
		(response) => response.ok,
		() => false,
	);
	return alive ? `ws://127.0.0.1:${port}${path}` : undefined;
};

const sendFixture = (record: RunRecord) => [
	process.execPath,
	join(repoRoot, "scripts", "otel-sdk-fixture.ts"),
	record.endpoint,
];
/** The run's own copy, so its command line tells Cleanup whose seeder it is. */
const seederPath = ({ scratch }: Pick<RunRecord, "scratch">) => join(scratch, "seed-telemetry.ts");
const sendSeed = (record: RunRecord, args: ReadonlyArray<string>) => [
	record.bun,
	seederPath(record),
	...args,
	"--endpoint",
	record.endpoint,
];
/** 72 minutes: the seeder's busy hour, which holds every one of its awkward cases. */
const defaultSeed = ["--days", "0.05"];

const launch = async (args: ReadonlyArray<string>): Promise<void> => {
	const { values } = parseArgs({
		args: [...args],
		options: { empty: { type: "boolean", default: false }, "no-browser": { type: "boolean", default: false } },
	});
	if (existsSync(evidence))
		throw new Failure(`${evidence} already exists. Pick a new run name to keep its evidence.`);
	const started = Date.now();
	const [commit, port] = await Promise.all([mustRun(["git", "rev-parse", "--short", "HEAD"]), freePort()]);
	await mkdir(dirname(evidence), { recursive: true });
	await mkdir(evidence);
	transcribe(heading);
	const record: RunRecord = {
		run,
		commit,
		sources: "",
		scratch: realpathSync(await mkdtemp(join(tmpdir(), `${scratchPrefix}${run}-`))),
		bun: process.execPath,
		port,
		endpoint: `http://127.0.0.1:${port}`,
		seeded: !values.empty,
		browser: !values["no-browser"],
		launchedAt: new Date().toISOString(),
	};
	const { scratch } = record;
	// Recorded before anything starts, so Cleanup works even when Launch is interrupted.
	await writeRecord(record);
	try {
		await Promise.all(["home", "bin", "state"].map((name) => mkdir(join(scratch, name))));
		// Stands in for the desktop's URL opener, so bare `belfry` records the page instead of opening a real browser.
		for (const opener of ["open", "xdg-open"]) {
			const path = join(scratch, "bin", opener);
			await writeFile(path, `#!/bin/sh\nprintf '%s\\n' "$*" >> '${join(evidence, "opened-urls.log")}'\n`);
			await chmod(path, 0o755);
		}
		await writeCommand(record);
		await writeRecord({ ...record, sources: await buildSnapshot(scratch) });
		await mustRun(belfryCommand(record, ["daemon", "start", "--json"]), isolatedEnvironment(record));
		await Promise.all([
			...(values["no-browser"] ? [] : [startChrome(record)]),
			...(values.empty ? [] : [mustRun(sendSeed(record, defaultSeed)), mustRun(sendFixture(record))]),
		]);
		out(`Launched run "${run}" from ${commit} at ${record.endpoint} in ${Date.now() - started} ms.`);
		await doctor();
	} catch (error) {
		await cleanup();
		throw error;
	}
};

const doctor = async (): Promise<void> => {
	const record = activeRecord();
	const checks: ReadonlyArray<readonly [string, () => Promise<string>]> = [
		[
			"daemon",
			async () => {
				const status = JSON.parse(
					(await capture(belfryCommand(record, ["daemon", "status", "--json"]), isolatedEnvironment(record)))
						.stdout,
				) as { state: string; pid?: number; endpoint?: string; message: string };
				if (status.state !== "running") throw new Failure(status.message);
				const owned = (await runProcesses(record)).some(({ pid }) => pid === status.pid);
				if (!owned || status.endpoint !== record.endpoint)
					throw new Failure(`PID ${status.pid} at ${status.endpoint} does not belong to this run`);
				return `PID ${status.pid} of this run owns ${record.endpoint}`;
			},
		],
		[
			"health",
			async () => {
				const health = (await (await fetch(`${record.endpoint}/api/health`)).json()) as Record<string, unknown>;
				if (health.status !== "ok" || health.writerReady !== true || health.readsAvailable !== true)
					throw new Failure(JSON.stringify(health));
				return "writer and reads are ready";
			},
		],
		[
			"build",
			async () => {
				if (hashSources(repoRoot, await listSources()) !== record.sources)
					throw new Failure("sources changed since Launch; launch a new run to test the current code");
				return `matches the current sources (${record.commit} plus any local changes)`;
			},
		],
		[
			"workspace",
			async () => {
				const page = await fetch(`${record.endpoint}/traces`);
				if (!page.ok || !(await page.text()).includes('<div id="root"'))
					throw new Failure(`/traces returned HTTP ${page.status} without the Workspace`);
				return "/traces serves the web Workspace";
			},
		],
		[
			"seed",
			async () => {
				if (!record.seeded) return "skipped, launched with --empty";
				const trace = await fetch(`${record.endpoint}/api/traces/${fixtureTraceId}`);
				if (!trace.ok) throw new Failure(`fixture trace returned HTTP ${trace.status}`);
				return "fixture trace is stored";
			},
		],
		[
			"browser",
			async () => {
				if (record.browser === false) return "skipped, launched with --no-browser";
				if ((await chromeSocket(record)) === undefined) throw new Failure("Chrome is not reachable");
				return "Chrome is reachable";
			},
		],
	];
	const results = await Promise.all(
		checks.map(async ([name, check]) => {
			try {
				return { ok: true, line: `ok    ${name}: ${await check()}` };
			} catch (error) {
				return { ok: false, line: `FAIL  ${name}: ${error instanceof Error ? error.message : String(error)}` };
			}
		}),
	);
	for (const { line } of results) out(line);
	if (results.some(({ ok }) => !ok)) throw new Failure("Unhealthy. Do not drive this instance.");
	out("Healthy. Auth: none, Belfry is loopback-only.");
};

const cleanup = async (): Promise<void> => {
	const record = readRecord();
	const signalAll = async (signal: NodeJS.Signals, limitMs: number): Promise<boolean> => {
		for (const { pid } of await runProcesses(record)) {
			try {
				process.kill(pid, signal);
			} catch {
				// It exited between listing and signalling.
			}
		}
		return (
			(await poll(limitMs, async () => ((await runProcesses(record)).length === 0 ? true : undefined))) === true
		);
	};
	// SIGTERM is also what `belfry daemon stop` sends: the Daemon drains accepted writes and removes its registry.
	if (!(await signalAll("SIGTERM", 5_000)) && !(await signalAll("SIGKILL", 5_000)))
		throw new Failure(`Still running: ${JSON.stringify(await runProcesses(record))}`);
	if (!basename(record.scratch).startsWith(scratchPrefix)) throw new Failure(`Refusing to delete ${record.scratch}`);
	await rm(record.scratch, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
	if (record.cleanedUpAt === undefined) await writeRecord({ ...record, cleanedUpAt: new Date().toISOString() });
	out(`Stopped run "${run}" and removed ${record.scratch}.`);
	out(`Evidence: ${evidence} (${(await readdir(evidence, { recursive: true })).join(", ")})`);
};

// ---------------------------------------------------------------------------------------------------------------------
// Drives

const api = async ([method = "", path = "", body]: ReadonlyArray<string>): Promise<void> => {
	const { endpoint } = activeRecord();
	if (!/^[A-Z]+$/u.test(method) || !path.startsWith("/")) throw new Failure("Usage: api <METHOD> </path> [json]");
	const nowNs = BigInt(Date.now()) * 1_000_000n;
	const withTimes = (text: string) =>
		text.replaceAll("{from}", String(nowNs - 3_600_000_000_000n)).replaceAll("{to}", String(nowNs));
	const response = await fetch(`${endpoint}${withTimes(path)}`, {
		method,
		...(body === undefined ? {} : { body: withTimes(body), headers: { "content-type": "application/json" } }),
	});
	const text = await response.text();
	console.error(`HTTP ${response.status}`);
	transcribe(`HTTP ${response.status}\n`);
	out(text);
	if (!response.ok) process.exitCode = 1;
};

const targetOptions = {
	role: { type: "string" },
	name: { type: "string" },
	exact: { type: "boolean", default: false },
	label: { type: "string" },
	text: { type: "string" },
	css: { type: "string" },
	in: { type: "string" },
	nth: { type: "string" },
	// expect
	hidden: { type: "boolean", default: false },
	contains: { type: "string" },
	value: { type: "string" },
	attribute: { type: "string" },
	count: { type: "string" },
	url: { type: "string" },
} as const;
type TargetValues = ReturnType<typeof parseTarget>["values"];
const parseTarget = (args: ReadonlyArray<string>) =>
	parseArgs({ args: [...args], options: targetOptions, allowPositionals: true });

const locate = (page: Page, values: TargetValues): Locator => {
	const { exact } = values;
	let scope: Page | Locator = page;
	if (values.in !== undefined) {
		const [role = "", ...name] = values.in.split("=");
		scope = page.getByRole(role as Parameters<Page["getByRole"]>[0], { name: name.join("="), exact: true });
	}
	const found =
		values.role !== undefined
			? scope.getByRole(values.role as Parameters<Page["getByRole"]>[0], {
					...(values.name === undefined ? {} : { name: values.name, exact }),
				})
			: values.label !== undefined
				? scope.getByLabel(values.label, { exact })
				: values.text !== undefined
					? scope.getByText(values.text, { exact })
					: values.css !== undefined
						? scope.locator(values.css)
						: undefined;
	if (found === undefined) throw new Failure("This step has no target.");
	return values.nth === undefined ? found : found.nth(Number(values.nth));
};

/** Returns what is wrong, or undefined once the expectation holds. */
const mismatch = async (page: Page, values: TargetValues): Promise<string | undefined> => {
	if (values.url !== undefined)
		return new RegExp(values.url, "u").test(page.url()) ? undefined : `URL is ${page.url()}`;
	const matches = locate(page, values);
	const count = await matches.count();
	if (values.count !== undefined) return count === Number(values.count) ? undefined : `found ${count}`;
	const visible = matches.filter({ visible: true });
	const visibleCount = await visible.count();
	if (values.hidden) return visibleCount === 0 ? undefined : `${visibleCount} of ${count} matches are visible`;
	if (visibleCount === 0) return `found ${count}, none visible`;
	const target = visible.first();
	if (values.contains !== undefined) {
		const text = await target.innerText();
		return text.includes(values.contains) ? undefined : `text is ${JSON.stringify(text)}`;
	}
	if (values.value !== undefined) {
		const value = await target.inputValue();
		return value === values.value ? undefined : `value is ${JSON.stringify(value)}`;
	}
	if (values.attribute !== undefined) {
		const [name = "", ...expected] = values.attribute.split("=");
		const actual = await target.getAttribute(name);
		return actual === expected.join("=") ? undefined : `${name} is ${JSON.stringify(actual)}`;
	}
	return undefined;
};

/** What each action takes: how many words besides flags, and whether it needs a target. */
const grammar: Record<string, { readonly words: number; readonly target: boolean }> = {
	goto: { words: 1, target: false },
	reload: { words: 0, target: false },
	back: { words: 0, target: false },
	forward: { words: 0, target: false },
	click: { words: 0, target: true },
	fill: { words: 1, target: true },
	select: { words: 1, target: true },
	check: { words: 0, target: true },
	uncheck: { words: 0, target: true },
	press: { words: 1, target: false },
	resize: { words: 2, target: false },
	expect: { words: 0, target: true },
	snapshot: { words: 0, target: false },
	capture: { words: 1, target: false },
};

/** An absolute URL, or a path that resolves to one, could lead to another Belfry and so to evidence about the wrong one. */
const isPath = (path: string): boolean => {
	const base = "http://127.0.0.1";
	return path.startsWith("/") && URL.parse(path, base)?.origin === base;
};
const isPattern = (source: string): boolean => {
	try {
		return new RegExp(source, "u") instanceof RegExp;
	} catch {
		return false;
	}
};

type Step = { readonly text: string; readonly action: string; readonly words: ReadonlyArray<string> } & {
	readonly values: TargetValues;
};

/** Rejects anything that would otherwise be ignored, because an ignored flag turns into a check that always passes. */
const parseStep = (argv: ReadonlyArray<string>): Step => {
	const text = argv.map((word) => (/\s|^$/u.test(word) ? `"${word}"` : word)).join(" ");
	const reject = (reason: string): never => {
		throw new Failure(`Invalid step: ${text}\n  ${reason}`);
	};
	const [action = "", ...args] = argv;
	const rule = grammar[action];
	if (rule === undefined) return reject(`Unknown browser action. Use ${Object.keys(grammar).join(", ")}.`);
	const parsed = (() => {
		try {
			return parseTarget(args);
		} catch (error) {
			return reject(error instanceof Error ? error.message : String(error));
		}
	})();
	const { values, positionals: words } = parsed;
	if (words.length !== rule.words)
		reject(`${action} takes ${rule.words} words besides flags, got ${words.length}. Quote text that has spaces.`);
	const given = (names: ReadonlyArray<keyof TargetValues>) =>
		names.filter((name) => values[name] !== undefined && values[name] !== false);
	const targets = given(["role", "label", "text", "css"]);
	const refinements = given(["name", "exact", "in", "nth"]);
	const conditions = given(["hidden", "contains", "value", "attribute", "count", "url"]);
	if (action !== "expect" && conditions.length > 0) reject(`--${conditions[0]} only works with expect.`);
	if (conditions.length > 1) reject(`Check one condition per expect, got --${conditions.join(", --")}.`);
	const needsTarget = rule.target && values.url === undefined;
	if (targets.length !== (needsTarget ? 1 : 0))
		reject(needsTarget ? "Give exactly one of --role, --label, --text, or --css." : "This step takes no target.");
	if (!needsTarget && refinements.length > 0) reject(`--${refinements[0]} needs a target.`);
	if (values.name !== undefined && values.role === undefined) reject("--name needs --role.");
	if (values.exact && values.name === undefined && values.label === undefined && values.text === undefined)
		reject("--exact needs --name, --label, or --text.");
	if (values.in !== undefined && !/^[a-z]+=./u.test(values.in)) reject("--in takes <role>=<exact name>.");
	for (const name of ["nth", "count"] as const)
		if (values[name] !== undefined && !/^\d+$/u.test(values[name])) reject(`--${name} takes a whole number.`);
	if (values.attribute !== undefined && !/^[\w-]+=/u.test(values.attribute))
		reject("--attribute takes <name>=<value>.");
	const [word = ""] = words;
	if (action === "goto" && !isPath(word)) reject("goto takes a path, such as /traces.");
	if (action === "resize" && !words.every((size) => /^[1-9]\d*$/u.test(size))) reject("Usage: resize 390 844");
	if (action === "capture" && !/^[a-z0-9][a-z0-9/-]*$/u.test(word))
		reject("Usage: capture <feature>/<state>, in lower case.");
	if (values.url !== undefined && !isPattern(values.url)) reject("--url takes a regular expression.");
	return { text, action, words, values };
};

const saveCapture = async (page: Page, name: string): Promise<void> => {
	const path = join(evidence, name);
	await mkdir(dirname(path), { recursive: true });
	await Promise.all([
		page.screenshot({ path: `${path}.png` }),
		page
			.locator("body")
			.ariaSnapshot()
			.then((snapshot) => writeFile(`${path}.aria.yml`, `# ${page.url()}\n${snapshot}\n`)),
	]);
	out(`Saved ${path}.png and ${path}.aria.yml`);
};

const splitWords = (line: string): ReadonlyArray<string> => {
	const word = /(?:"[^"]*"|'[^']*'|[^\s"'])+/gu;
	if (line.replace(word, "").trim() !== "") throw new Failure(`Unbalanced quotes: ${line.trim()}`);
	return [...line.matchAll(word)].map(([text]) =>
		text.replace(/"([^"]*)"|'([^']*)'/gu, (_, double?: string, single?: string) => double ?? single ?? ""),
	);
};

const browser = async (args: ReadonlyArray<string>): Promise<void> => {
	const record = activeRecord();
	const batch = args.length === 1 && args[0] === "steps";
	const lines = batch ? (await Bun.stdin.text()).split("\n").filter((line) => !/^\s*(#|$)/u.test(line)) : [];
	// Every step is checked before the first one runs, so a typo cannot leave a journey half done.
	const steps = (batch ? lines.map(splitWords) : [args]).map(parseStep);
	if (steps.length === 0) throw new Failure("No steps on standard input.");
	const socket = await chromeSocket(record);
	if (socket === undefined) throw new Failure("Chrome is not reachable. Run doctor.");
	const connection = await chromium.connectOverCDP(socket, { timeout: waitMs });
	try {
		const page = connection.contexts()[0]?.pages()[0];
		if (page === undefined) throw new Failure("Chrome has no open page.");
		page.setDefaultTimeout(waitMs);
		// The size lasts only as long as a connection, so every command applies the chosen one again.
		const sizeFile = Bun.file(join(record.scratch, "viewport.json"));
		await page.setViewportSize((await sizeFile.exists()) ? await sizeFile.json() : { width: 1440, height: 1000 });
		for (const step of steps) {
			try {
				await performStep(record, page, step);
			} catch (error) {
				const reason = error instanceof Error ? error.message : String(error);
				throw new Failure(`FAILED ${step.text}\n  ${reason}\n  at ${page.url()}`);
			}
			if (batch) out(`ok  ${step.text}`);
		}
		out(`now at ${page.url()}`);
	} finally {
		// This only disconnects: Chrome and the page stay as they are for the next command.
		await connection.close();
	}
};

const goto = async (page: Page, endpoint: string, path: string): Promise<void> => {
	const response = await page.goto(new URL(path, endpoint).href);
	if (response !== null && !response.ok()) throw new Failure(`${path} returned HTTP ${response.status()}`);
};

const performStep = async (record: RunRecord, page: Page, { action, values, words }: Step) => {
	const [argument = ""] = words;
	const actions: Record<string, () => Promise<unknown>> = {
		goto: () => goto(page, record.endpoint, argument),
		reload: () => page.reload(),
		back: () => page.goBack(),
		forward: () => page.goForward(),
		click: () => locate(page, values).click(),
		fill: () => locate(page, values).fill(argument),
		select: () => locate(page, values).selectOption(argument),
		check: () => locate(page, values).check(),
		uncheck: () => locate(page, values).uncheck(),
		press: () => page.keyboard.press(argument),
		resize: async () => {
			const [width = 0, height = 0] = words.map(Number);
			await page.setViewportSize({ width, height });
			await writeFile(join(record.scratch, "viewport.json"), JSON.stringify({ width, height }));
		},
		expect: async () => {
			let problem: string | undefined;
			const held = await poll(waitMs, async () => {
				problem = await mismatch(page, values);
				return problem === undefined ? true : undefined;
			});
			if (held === undefined)
				throw new Failure(`Expectation did not hold within ${waitMs / 1_000} s: ${problem}`);
		},
		snapshot: async () => out(await page.locator("body").ariaSnapshot()),
		capture: () => saveCapture(page, argument),
	};
	await actions[action]?.();
};

const commands: Record<string, () => Promise<unknown>> = {
	launch: () => launch(rest),
	doctor,
	cleanup,
	endpoint: async () => out(activeRecord().endpoint),
	bin: async () => out(join(activeRecord().scratch, "bin")),
	belfry: async () => {
		const record = activeRecord();
		const env = isolatedEnvironment(record);
		process.exitCode = await stream(belfryCommand(record, rest), join(record.scratch, "home"), env);
	},
	api: () => api(rest),
	fixture: async () => {
		process.exitCode = await stream(sendFixture(activeRecord()), repoRoot, process.env);
	},
	seed: async () => {
		const args = rest.length === 0 ? defaultSeed : rest;
		process.exitCode = await stream(sendSeed(activeRecord(), args), repoRoot, process.env);
	},
	browser: () => browser(rest),
};

transcribe(heading);
try {
	const perform = commands[command];
	if (perform === undefined) throw new Failure(`Unknown command. Use ${Object.keys(commands).join(", ")}.`);
	await perform();
} catch (error) {
	const message = error instanceof Failure ? error.message : error instanceof Error ? error.stack : String(error);
	console.error(message);
	transcribe(`${message}\n`);
	process.exitCode = 1;
}
transcribe(`[exit ${process.exitCode ?? 0}]\n`);
process.exit();
