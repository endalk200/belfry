import { Console, Effect, identity, Stdio } from "effect";
import { CliOutput, Command } from "effect/cli";

import { jsonFailure, reportsJsonFailures } from "../runtime/failures.js";
import { VERSION } from "../version.js";
import { commandCatalog, rootCommand } from "./root.js";

/** Replaces the help text that a mistyped flag would print to standard output. */
const jsonUsageErrors = (presenter: CliOutput.Presenter): CliOutput.Presenter => ({
	present: (event) =>
		event._tag === "InvalidInvocation"
			? Console.error(
					jsonFailure(
						"invalid_argument",
						event.errors.map(({ message }) => message).join(" "),
						`${event.commandPath.join(" ")} --help`,
					),
				)
			: presenter.present(event),
});

type CommandNode = {
	readonly name: string;
	readonly subcommands: ReadonlyArray<{ readonly commands: ReadonlyArray<CommandNode> }>;
};

/** Only the names of commands. The other arguments can be IDs, search text, and paths. */
const commandPath = (args: ReadonlyArray<string>, commands: ReadonlyArray<CommandNode> = commandCatalog) => {
	const path: Array<string> = [];
	let candidates = commands;
	for (const arg of args) {
		const command = candidates.find(({ name }) => name === arg);
		if (command === undefined) break;
		path.push(command.name);
		candidates = command.subcommands.flatMap((group) => group.commands);
	}
	return path;
};

const rootSpanNameFromArgs = (args: ReadonlyArray<string>): string => {
	if (args.includes("--version") || args.includes("-v")) {
		return "belfry.cli.version";
	}
	if (args.includes("--help") || args.includes("-h")) {
		return "belfry.cli.help";
	}

	return `belfry.cli.${commandPath(args).join(".") || "web"}`;
};

const commandNameFromRootSpan = (spanName: string): string => spanName.replace("belfry.cli.", "").replaceAll(".", " ");

const traceCliRun = <E, R>(args: ReadonlyArray<string>, effect: Effect.Effect<void, E, R>) =>
	Effect.suspend(() => {
		const spanName = rootSpanNameFromArgs(args);

		return Effect.gen(function* () {
			yield* Effect.logInfo("Belfry CLI command started", { version: VERSION });
			yield* effect;
		}).pipe(
			Effect.withSpan(spanName, {
				attributes: {
					"cli.command": commandNameFromRootSpan(spanName),
					"belfry.cli.version": VERSION,
				},
			}),
		);
	});

const normalizeCliArgs = (args: ReadonlyArray<string>) => args;

export const runCliWithArgs = (args: ReadonlyArray<string>) => {
	const commandArgs = normalizeCliArgs(args);

	return traceCliRun(
		commandArgs,
		Command.runWith(rootCommand, {
			version: VERSION,
		})(commandArgs).pipe(
			reportsJsonFailures(commandArgs) ? Effect.updateService(CliOutput.Presenter, jsonUsageErrors) : identity,
		),
	);
};

export const runCli = Stdio.Stdio.use(({ args }) => Effect.flatMap(args, runCliWithArgs));
