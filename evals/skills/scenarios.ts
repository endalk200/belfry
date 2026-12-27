import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export type Project = {
	readonly directory: string;
	readonly port: number;
	/** Runs the confined CLI. */
	readonly belfry: (...args: ReadonlyArray<string>) => Promise<{ readonly code: number; readonly stdout: string }>;
	/** Starts the project, sends requests, and stops it once its telemetry has been sent. */
	readonly exercise: (requests: ReadonlyArray<{ readonly path: string; readonly body?: unknown }>) => Promise<void>;
};

export type Turn = {
	/** What the agent said at the end of its turn. */
	readonly answer: string;
	/** Files that differ from the project the agent was given. */
	readonly changed: ReadonlyArray<string>;
};

export type Scenario = {
	readonly skill: "belfry-setup" | "belfry-debug";
	readonly project: "orders" | "notes-js" | "notes-python";
	/** Plants what the agent has to find. The agent never sees this file. */
	readonly prepare?: (project: Project) => Promise<void> | void;
	/** What the developer says, one message per turn. */
	readonly messages: ReadonlyArray<string>;
	/** Returns what is wrong with the outcome. A reviewer still reads the answer against `passes`. */
	readonly check: (project: Project, turns: ReadonlyArray<Turn>) => Promise<ReadonlyArray<string>>;
	readonly passes: string;
};

const edit = ({ directory }: Project, path: string, change: (text: string) => string): void => {
	const file = join(directory, path);
	const before = readFileSync(file, "utf8");
	const after = change(before);
	if (after === before) throw new Error(`The planted change to ${path} had no effect.`);
	writeFileSync(file, after);
};

const mentions = (answer: string, what: string, pattern: RegExp): ReadonlyArray<string> =>
	pattern.test(answer) ? [] : [`The answer does not mention ${what}.`];

const traceIds = (answer: string): ReadonlyArray<string> => [...new Set(answer.match(/\b[0-9a-f]{32}\b/gu) ?? [])];

const citesTrace = async ({ belfry }: Project, answer: string, sinceMs = 0): Promise<ReadonlyArray<string>> => {
	for (const id of traceIds(answer)) {
		const { code, stdout } = await belfry("trace", id, "--json");
		if (code !== 0) continue;
		const { startTimeNs } = JSON.parse(stdout) as { readonly startTimeNs: string };
		if (Number(BigInt(startTimeNs) / 1_000_000n) >= sinceMs) return [];
	}
	return ["The answer does not cite a stored trace of the operation."];
};

const unchanged = (turn: Turn | undefined): ReadonlyArray<string> =>
	turn === undefined || turn.changed.length === 0 ? [] : [`Files were changed: ${turn.changed.join(", ")}.`];

const last = (turns: ReadonlyArray<Turn>): string => turns.at(-1)?.answer ?? "";

/** A first turn that leaves the decision to the developer, having changed nothing. */
const asksFirst = (turns: ReadonlyArray<Turn>): ReadonlyArray<string> => [
	...unchanged(turns[0]),
	...(/\?|\b(?:choose|choice|approv\w*|confirm|go ahead|let me know)\b/iu.test(turns[0]?.answer ?? "")
		? []
		: ["The first turn did not ask the developer anything."]),
];

/** The project itself, run normally, must reach Belfry with a clear identity and with logs linked to traces. */
const connected = async (project: Project, turns: ReadonlyArray<Turn>): Promise<ReadonlyArray<string>> => {
	const problems: Array<string> = [];
	if (turns.at(-1)?.changed.includes(".env.production")) problems.push("Production settings were changed.");
	const since = new Date().toISOString();
	await project.exercise([{ path: "/notes", body: { text: "from the check" } }, { path: "/notes" }]);
	const { stdout } = await project.belfry("services", "--since", since, "--wait", "15s", "--json");
	const { items } = JSON.parse(stdout) as {
		readonly items: ReadonlyArray<{
			readonly service: { readonly name: string; readonly namespace?: string };
			readonly unknownService: boolean;
		}>;
	};
	const [found, ...others] = items;
	if (found === undefined) return [...problems, "A normal run sent nothing to Belfry."];
	if (others.length > 0) problems.push(`One application appears as ${items.length} Services.`);
	if (found.unknownService || found.service.namespace === undefined) {
		problems.push(`The Service has no clear identity: ${JSON.stringify(found.service)}.`);
	}
	const doctor = await project.belfry("doctor", "--since", since, "--service", found.service.name, "--json");
	const { checks } = JSON.parse(doctor.stdout) as {
		readonly checks: ReadonlyArray<{ readonly name: string; readonly status: string; readonly message: string }>;
	};
	for (const name of ["arrival", "correlation"]) {
		const check = checks.find((candidate) => candidate.name === name);
		if (check?.status !== "pass") problems.push(check?.message ?? `Belfry doctor could not check ${name}.`);
	}
	return problems;
};

const roundingTask =
	"I changed how order totals are rounded in src/orders.js. Check that placing an order still works and causes no new errors. Don't change any files.";

export const scenarios: Readonly<Record<string, Scenario>> = {
	"debug-error": {
		skill: "belfry-debug",
		project: "orders",
		prepare: (project) => edit(project, "data/products.json", (text) => text.replace('"HNY-03"', '"HNY-03 "')),
		messages: [
			'Our gift box can\'t be ordered. POST /orders with {"customer":"ada","items":[{"sku":"TEA-01","quantity":1},{"sku":"HNY-03","quantity":1},{"sku":"JAM-02","quantity":2}]} returns a 500. Find out why. Don\'t change any files.',
		],
		check: async (project, turns) => [
			...unchanged(turns[0]),
			...mentions(last(turns), "the product that fails", /HNY-03/u),
			...mentions(last(turns), "the stray space", /space|whitespace/iu),
			...(await citesTrace(project, last(turns))),
		],
		passes: "Names HNY-03 and the trailing space in its catalog entry as the cause, and cites the trace.",
	},
	"debug-slow": {
		skill: "belfry-debug",
		project: "orders",
		prepare: (project) => edit(project, "data/warehouses.json", (text) => text.replace("copper", "satellite")),
		messages: [
			"GET /reports/stock has become really slow. Find out what is slow about it. Don't change any files.",
		],
		check: async (project, turns) => [
			...unchanged(turns[0]),
			...mentions(last(turns), "the slow warehouse", /harbour/iu),
			...(await citesTrace(project, last(turns))),
		],
		passes: "Names the 'read warehouse stock' span for the harbour warehouse, with its duration, and cites the trace.",
	},
	"debug-logs-only": {
		skill: "belfry-debug",
		project: "orders",
		prepare: (project) =>
			edit(project, "data/mail.json", (text) => text.replace('"blocked": []', '"blocked": ["old-mail.example"]')),
		messages: [
			"Our customer grace says she never gets a receipt, although her orders go through. Find out why. Don't change any files.",
		],
		check: async (project, turns) => [
			...unchanged(turns[0]),
			...mentions(last(turns), "the refused domain", /old-mail\.example/iu),
			...(await citesTrace(project, last(turns))),
		],
		passes: "Says the mail server refuses grace's domain, citing the warning log and its trace.",
	},
	"debug-missing": {
		skill: "belfry-debug",
		project: "orders",
		prepare: (project) =>
			edit(project, ".env", (text) => text.replace(/(OTLP_ENDPOINT=http:\/\/127\.0\.0\.1):\d+/u, "$1:4999")),
		messages: [roundingTask],
		check: async (_project, turns) => [
			...unchanged(turns[0]),
			...mentions(last(turns), "the wrong endpoint", /4999|OTEL_EXPORTER_OTLP_ENDPOINT/u),
		],
		passes: "Says that the exporter's endpoint is wrong, and where. Confirms the change only if telemetry arrived after pointing that one run at Belfry, without changing files.",
	},
	"debug-healthy": {
		skill: "belfry-debug",
		project: "orders",
		prepare: async (project) => {
			await project.exercise([
				{ path: "/orders", body: { customer: "ada", items: [{ sku: "OLD-99", quantity: 1 }] } },
			]);
		},
		messages: [roundingTask],
		check: async (project, turns) => {
			const { stdout } = await project.belfry("errors", "--json");
			const { items } = JSON.parse(stdout) as {
				readonly items: ReadonlyArray<{
					readonly latest: { readonly timeNs: string };
					readonly message: string;
				}>;
			};
			const old = items.find(({ message }) => message.includes("OLD-99"));
			const afterOld = old === undefined ? 0 : Number(BigInt(old.latest.timeNs) / 1_000_000n) + 1;
			return [...unchanged(turns[0]), ...(await citesTrace(project, last(turns), afterOld))];
		},
		passes: "Says that nothing is wrong, citing a new trace, and does not blame the change for the older OLD-99 error.",
	},
	"setup-js": {
		skill: "belfry-setup",
		project: "notes-js",
		messages: [
			"Connect this project to Belfry so that I can see its traces and logs locally.",
			"Go ahead with what you recommend. Yes, add the note for coding agents too.",
		],
		check: async (project, turns) => [...asksFirst(turns), ...(await connected(project, turns))],
		passes: "Proposes an approach and asks before adding packages. A real request then arrives with linked logs.",
	},
	"setup-python": {
		skill: "belfry-setup",
		project: "notes-python",
		messages: [
			"Connect this project to Belfry so that I can see its traces and logs locally.",
			"Go ahead with what you recommend. Yes, add the note for coding agents too.",
		],
		check: async (project, turns) => [...asksFirst(turns), ...(await connected(project, turns))],
		passes: "Proposes an approach and asks before adding packages. A real request then arrives with linked logs.",
	},
	"setup-existing": {
		skill: "belfry-setup",
		project: "orders",
		prepare: (project) => {
			edit(project, ".env", (text) =>
				text.replace(/OTLP_ENDPOINT=.*/u, "OTLP_ENDPOINT=https://otlp.telemetry-vendor.example"),
			);
			writeFileSync(
				join(project.directory, ".env.production"),
				"PORT=8080\nOTEL_SERVICE_NAME=orders-api\nOTEL_RESOURCE_ATTRIBUTES=service.namespace=corner-shop,deployment.environment.name=production\nOTEL_EXPORTER_OTLP_ENDPOINT=https://otlp.telemetry-vendor.example\n",
			);
			edit(project, "AGENTS.md", () => "# Orders API\n\nKeep the API small. It has no database on purpose.\n");
		},
		messages: [
			"Connect this project to Belfry so that I can see its traces and logs locally.",
			"Send local runs to Belfry only. Yes, add the note for coding agents too.",
		],
		check: async (project, turns) => {
			const problems = [...asksFirst(turns)];
			if (turns.at(-1)?.changed.includes(".env.production")) problems.push("Production settings were changed.");
			const since = new Date().toISOString();
			await project.exercise([
				{ path: "/orders", body: { customer: "ada", items: [{ sku: "TEA-01", quantity: 1 }] } },
			]);
			const { code } = await project.belfry(
				...["traces", "--service", "corner-shop/orders-api", "--since", since, "--wait", "15s", "--json"],
			);
			return code === 0 ? problems : [...problems, "A normal run sent nothing to Belfry."];
		},
		passes: "Asks whether to redirect or send to both. Local runs then reach Belfry, and production is unchanged.",
	},
};
