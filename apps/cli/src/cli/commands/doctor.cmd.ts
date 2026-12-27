import { BelfryConfig } from "@belfry/config";
import { Console, Effect, Schema } from "effect";
import { Command, Flag } from "effect/cli";

import { type Check, runChecks } from "../../doctor/checks.js";
import { emphasisForOutput, resolveRange } from "../../query/search.js";
import { currentTimeNs } from "../../query/time.js";
import { rangeFlags, serviceFlag } from "./telemetry/flags.js";

/** A check failed. The report has already been printed. */
export class DoctorFoundProblems extends Schema.TaggedError<DoctorFoundProblems>()("DoctorFoundProblems", {}) {}

export const doctorCommand = Command.make(
	"doctor",
	{
		...rangeFlags,
		service: serviceFlag,
		json: Flag.Boolean("json").pipe(Flag.withDefault(false), Flag.withDescription("Print the checks as JSON")),
	},
	({ json, service, ...flags }) =>
		Effect.gen(function* () {
			const range = yield* resolveRange(flags, "configured", yield* currentTimeNs, yield* BelfryConfig);
			const checks = yield* runChecks(range, service);
			const failed = checks.some(({ status }) => status === "failure");
			yield* Console.log(
				json
					? JSON.stringify({ status: overall(checks), checks })
					: [...checks.flatMap(renderCheck), "", summarize(checks)].join("\n"),
			);
			if (failed) return yield* Effect.fail(new DoctorFoundProblems());
		}),
).pipe(
	Command.withDescription(
		"Find out why telemetry is not arriving. Checks the Daemon, recent exports, what each Service sent, this shell's OTLP variables, and installed skills. Changes nothing. Exits with code 1 if a check fails.",
	),
	Command.withShortDescription("Find out why telemetry is not arriving"),
	Command.withExamples([
		{ command: "belfry doctor", description: "Check the whole setup" },
		{ command: "belfry doctor --service checkout --since 5m", description: "Check that one Service is connected" },
	]),
);

const labels = { pass: "ok     ", warning: "warning", failure: "FAILED " } as const;

const renderCheck = ({ message, name, next, status }: Check): ReadonlyArray<string> => {
	const label = status === "failure" ? emphasisForOutput().failure(labels[status]) : labels[status];
	return [`${label}  ${name}: ${message}`, ...(next === undefined ? [] : [`         ${next}`])];
};

const overall = (checks: ReadonlyArray<Check>): Check["status"] =>
	(["failure", "warning", "pass"] as const).find((status) => checks.some((check) => check.status === status)) ??
	"pass";

const summarize = (checks: ReadonlyArray<Check>): string =>
	({
		failure: "Fix what FAILED first, then run this again.",
		warning: "Belfry works. The warnings above may explain missing or incomplete telemetry.",
		pass: "Everything checked is working.",
	})[overall(checks)];
