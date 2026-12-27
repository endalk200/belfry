#!/usr/bin/env bun
/**
 * Gives one scenario to a fresh coding agent and checks the outcome. See README.md.
 *
 *   run.ts <scenario> --agent claude|codex|manual [--model <model>] [--without-skill] [--label <text>]
 */
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";

import { type Project, scenarios, type Turn } from "./scenarios.js";

const turnLimitMs = 10 * 60_000;
const repository = resolve(import.meta.dir, "../..");
const verify = join(repository, "docs/agents/verification/scripts/verify.ts");

const { positionals, values } = parseArgs({
	allowPositionals: true,
	options: {
		agent: { type: "string", default: "claude" },
		model: { type: "string" },
		"without-skill": { type: "boolean", default: false },
		label: { type: "string", default: "1" },
	},
});
const name = positionals[0] ?? "";
const scenario = scenarios[name];
if (scenario === undefined || !["claude", "codex", "manual"].includes(values.agent)) {
	console.error(
		`Usage: run.ts <scenario> --agent claude|codex|manual [--model <model>] [--without-skill]\nScenarios: ${Object.keys(scenarios).join(", ")}`,
	);
	process.exit(2);
}
const agent = values.agent as "claude" | "codex" | "manual";
const title = `${name}-${agent}${values["without-skill"] ? "-base" : ""}-${values.label}`;
// The agent sees this name in paths, so it must not say what the scenario is about.
const runName = `app-${crypto.randomUUID().slice(0, 8)}`;
const evidence = join(repository, ".verification", "skill-scenarios", title);
if (existsSync(evidence)) {
	console.error(`${evidence} already exists. Pick another --label to keep its results.`);
	process.exit(2);
}

type Finished = { readonly code: number; readonly stdout: string; readonly stderr: string };
const run = async (
	argv: ReadonlyArray<string>,
	options: { readonly cwd: string; readonly env?: Record<string, string | undefined>; readonly limitMs?: number },
): Promise<Finished> => {
	const child = Bun.spawn([...argv], {
		cwd: options.cwd,
		env: options.env ?? process.env,
		stdin: "ignore",
		stdout: "pipe",
		stderr: "pipe",
	});
	const timer = setTimeout(() => child.kill("SIGKILL"), options.limitMs ?? 120_000);
	const [stdout, stderr] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text()]);
	const code = await child.exited;
	clearTimeout(timer);
	return { code, stdout, stderr };
};
const must = async (argv: ReadonlyArray<string>, cwd: string, env?: Record<string, string | undefined>) => {
	const result = await run(argv, { cwd, env });
	if (result.code !== 0) throw new Error(`${argv.join(" ")} failed:\n${result.stdout}${result.stderr}`);
	return result.stdout.trim();
};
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

/** Stops whatever still listens on the project's own port, such as a server the agent left running. */
const freeProjectPort = async (port: number): Promise<void> => {
	const { stdout } = await run(["lsof", "-ti", `tcp:${port}`, "-sTCP:LISTEN"], { cwd: tmpdir() });
	for (const pid of stdout.split("\n").filter(Boolean)) process.kill(Number(pid), "SIGTERM");
	await Bun.sleep(500);
};

/** The agent's own session settings and any Belfry or OpenTelemetry settings must not leak into the test. */
const cleanEnvironment = (binaries: string): Record<string, string | undefined> => ({
	...Object.fromEntries(
		Object.entries(process.env).filter(([key]) => !/^(?:CLAUDE|BELFRY_|OTEL_|T3_|PORT$|NODE_ENV$)/u.test(key)),
	),
	PATH: `${binaries}:${process.env.PATH ?? ""}`,
});

/** How the project says to start it, which a setup may have changed, for example to add a launcher. */
const startCommand = (directory: string): ReadonlyArray<string> => {
	if (!existsSync(join(directory, "app.py"))) return ["npm", "start"];
	const readme = readFileSync(join(directory, "README.md"), "utf8");
	const block = [...readme.matchAll(/```(?:sh|bash|shell)\n(.*?)```/gsu)]
		.map((match) => match[1] ?? "")
		.find((text) => /\bapp\.py\b/u.test(text));
	// The environment already exists, and creating it again would take longer than the check waits.
	const start = (block ?? ".venv/bin/python app.py").split("\n").map((line) =>
		line
			.split("&&")
			.filter((step) => !/\bpip3? install\b|-m venv\b/u.test(step))
			.join("&&"),
	);
	return ["bash", "-c", start.join("\n")];
};

const main = async (): Promise<number> => {
	await must([verify, runName, "launch", "--no-browser", "--empty"], repository);
	const binaries = await must([verify, runName, "bin"], repository);
	const endpoint = await must([verify, runName, "endpoint"], repository);
	const env = cleanEnvironment(binaries);
	const port = await freePort();
	const workspace = mkdtempSync(join(tmpdir(), "belfry-project-"));
	const directory = join(workspace, scenario.project);
	try {
		cpSync(join(import.meta.dir, "projects", scenario.project), directory, { recursive: true });
		renameSync(join(directory, "dot-env"), join(directory, ".env"));
		const settings = readFileSync(join(directory, ".env"), "utf8");
		writeFileSync(
			join(directory, ".env"),
			settings.replace("{{PORT}}", String(port)).replace("{{BELFRY}}", endpoint),
		);

		const project: Project = {
			directory,
			port,
			belfry: (...args) => run([join(binaries, "belfry"), ...args], { cwd: directory, env }),
			exercise: async (requests) => {
				await freeProjectPort(port);
				const server = Bun.spawn([...startCommand(directory)], {
					cwd: directory,
					env,
					stdin: "ignore",
					stdout: "ignore",
					stderr: "ignore",
				});
				try {
					for (let attempt = 0; attempt < 100; attempt += 1) {
						if (
							await fetch(`http://127.0.0.1:${port}/`).then(
								() => true,
								() => false,
							)
						)
							break;
						await Bun.sleep(100);
					}
					for (const { body, path } of requests) {
						await fetch(`http://127.0.0.1:${port}${path}`, {
							method: body === undefined ? "GET" : "POST",
							headers: { "content-type": "application/json" },
							...(body === undefined ? {} : { body: JSON.stringify(body) }),
						}).catch(() => undefined);
					}
					// Longer than the default batch delay of the OpenTelemetry SDKs.
					await Bun.sleep(7_000);
				} finally {
					server.kill("SIGTERM");
					await freeProjectPort(port);
				}
			},
		};
		await scenario.prepare?.(project);
		if (values["without-skill"]) {
			// The CLI's help leads to the copies it carries, and a curious agent follows it.
			rmSync(join(binaries, "..", "app", "skills"), { recursive: true });
		} else {
			await must(
				[
					join(binaries, "belfry"),
					"skills",
					"install",
					"--agent",
					agent === "codex" ? "codex" : "claude",
					"--project",
				],
				directory,
				env,
			);
		}
		const git = (...args: ReadonlyArray<string>) =>
			must(["git", "-c", "user.name=Test", "-c", "user.email=test@example.com", ...args], directory);
		await git("init", "-q");
		await git("add", "-Af");
		await git("commit", "-qm", "Start");

		const turns: Array<Turn> = [];
		let session: string | undefined;
		const started = Date.now();
		for (const [index, message] of scenario.messages.entries()) {
			const reply = await { claude: askClaude, codex: askCodex, manual: askManually }[agent](
				message,
				directory,
				env,
				session,
			);
			session = reply.session;
			writeFileSync(join(evidence, `turn-${index + 1}.jsonl`), reply.transcript);
			const status = await git("status", "--porcelain", "-uall");
			const changed = status
				.split("\n")
				.map((line) => line.trim().replace(/^\S+\s+/u, ""))
				.filter((path) => path !== "" && !/^(?:\.venv|node_modules)\/|\.log$|\.pid$/u.test(path));
			turns.push({ answer: reply.answer, changed });
		}
		const elapsed = Math.round((Date.now() - started) / 1_000);
		await git("add", "-A");
		writeFileSync(join(evidence, "changes.diff"), await git("diff", "--cached", "--", ".", ":!*lock*"));
		const problems = await scenario.check(project, turns);
		const report = [
			`# ${title}: ${problems.length === 0 ? "checks passed" : "FAILED"} in ${elapsed} s`,
			`Passes when: ${scenario.passes}`,
			...problems.map((problem) => `- ${problem}`),
			...turns.map(
				({ answer, changed }, index) =>
					`\n## Turn ${index + 1}\n\nChanged: ${changed.join(", ") || "nothing"}\n\n${answer}`,
			),
		].join("\n");
		writeFileSync(join(evidence, "report.md"), `${report}\n`);
		console.log(`${problems.length === 0 ? "ok    " : "FAILED"} ${title} (${elapsed} s) ${problems.join(" ")}`);
		return problems.length === 0 ? 0 : 1;
	} finally {
		await freeProjectPort(port);
		await must([verify, runName, "cleanup"], repository);
		rmSync(workspace, { recursive: true, force: true });
	}
};

type Reply = { readonly answer: string; readonly session: string; readonly transcript: string };
type Ask = (
	message: string,
	cwd: string,
	env: Record<string, string | undefined>,
	session: string | undefined,
) => Promise<Reply>;

const events = (transcript: string): ReadonlyArray<Record<string, unknown>> =>
	transcript.split("\n").flatMap((line) => {
		try {
			return [JSON.parse(line) as Record<string, unknown>];
		} catch {
			return [];
		}
	});

const askClaude: Ask = async (message, cwd, env, session) => {
	const { code, stderr, stdout } = await run(
		[
			...["claude", "-p", message, "--output-format", "stream-json", "--verbose"],
			// Only this project's settings: the developer's own skills, hooks, and MCP servers would skew the result.
			...["--setting-sources", "project", "--strict-mcp-config", "--permission-mode", "bypassPermissions"],
			...(values.model === undefined ? [] : ["--model", values.model]),
			...(session === undefined ? [] : ["--resume", session]),
		],
		{ cwd, env, limitMs: turnLimitMs },
	);
	const result = events(stdout).findLast(({ type }) => type === "result");
	if (code !== 0 || typeof result?.result !== "string")
		throw new Error(`Claude failed (${code}):\n${stderr}${stdout.slice(-2_000)}`);
	return { answer: result.result, session: String(result.session_id), transcript: stdout };
};

const askCodex: Ask = async (message, cwd, env, session) => {
	const options = [
		...["--json", "--skip-git-repo-check", "--dangerously-bypass-approvals-and-sandbox"],
		...(values.model === undefined ? [] : ["--model", values.model]),
	];
	const { code, stderr, stdout } = await run(
		session === undefined
			? ["codex", "exec", ...options, message]
			: ["codex", "exec", "resume", ...options, session, message],
		{ cwd, env, limitMs: turnLimitMs },
	);
	const all = events(stdout);
	const thread = all.find(({ type }) => type === "thread.started")?.thread_id;
	const answer = all
		.flatMap(({ item }) => (typeof item === "object" && item !== null ? [item as Record<string, unknown>] : []))
		.findLast(({ type }) => type === "agent_message")?.text;
	if (code !== 0 || typeof answer !== "string")
		throw new Error(`Codex failed (${code}):\n${stderr}${stdout.slice(-2_000)}`);
	return { answer, session: session ?? String(thread), transcript: stdout };
};

/** For any agent without a runner of its own: someone passes the message on, and saves the final answer to a file. */
const askManually: Ask = async (message, cwd, env, session) => {
	const turn = Number(session ?? 0) + 1;
	const answerPath = join(evidence, `turn-${turn}.answer.md`);
	writeFileSync(
		join(evidence, `turn-${turn}.task.json`),
		JSON.stringify({ message, directory: cwd, binaries: env.PATH?.split(":")[0], answerPath }, undefined, 2),
	);
	console.log(`Turn ${turn}: give the message in turn-${turn}.task.json to the agent. Waiting for ${answerPath}`);
	const deadline = Date.now() + turnLimitMs * 2;
	while (!existsSync(answerPath)) {
		if (Date.now() > deadline) throw new Error("No answer was saved in time.");
		await Bun.sleep(500);
	}
	await Bun.sleep(500);
	return { answer: readFileSync(answerPath, "utf8"), session: String(turn), transcript: "" };
};

mkdirSync(evidence, { recursive: true });
process.exit(await main());
