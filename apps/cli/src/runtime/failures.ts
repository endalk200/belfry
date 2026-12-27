import { formatConfigError } from "@belfry/config";
import type { DaemonLifecycleFailure } from "@belfry/daemon/lifecycle";
import { Cause, Console, Data, Effect } from "effect";

import type { DatabaseOperationFailure } from "../cli/commands/database/index.js";
import type { DoctorFoundProblems } from "../cli/commands/doctor.cmd.js";
import type { SkillsFailure } from "../cli/commands/skills/index.js";
import type { WebBrowserFailure } from "../cli/commands/web.cmd.js";
import type { QueryFailure, WaitTimedOut } from "../query/failure.js";

export class ConfigValidationFailed extends Data.TaggedError("ConfigValidationFailed") {}

/** Commands that promise machine-readable failures along with machine-readable results. */
const jsonFailureCommands = new Set([
	"services",
	"errors",
	"traces",
	"trace",
	"span",
	"logs",
	"log",
	"attributes",
	"doctor",
]);

/** Read from the process by default, because configuration can fail before any command has parsed its flags. */
export const reportsJsonFailures = (args: ReadonlyArray<string> = process.argv.slice(2)): boolean => {
	const [command = "", ...flags] = args.filter((arg) => arg !== "--");
	return jsonFailureCommands.has(command) && flags.includes("--json");
};

export const jsonFailure = (code: string, message: string, command?: string): string =>
	JSON.stringify({ error: { code, message, ...(command === undefined ? {} : { command }) } });

const printAndFail = <E extends { readonly _tag: string }>(error: E, message: string, command?: string) =>
	Effect.suspend(() =>
		Console.error(
			reportsJsonFailures()
				? jsonFailure(
						"code" in error && typeof error.code === "string" ? error.code : error._tag,
						message,
						command,
					)
				: command === undefined
					? message
					: `${message}\nRun: ${command}`,
		),
	).pipe(Effect.andThen(Effect.fail(error)));

export const handleCliFailure = {
	ConfigFileAlreadyExists: (error: Parameters<typeof formatConfigError>[0]) =>
		printAndFail(error, formatConfigError(error)),
	ConfigFileParseError: (error: Parameters<typeof formatConfigError>[0]) =>
		printAndFail(error, formatConfigError(error)),
	ConfigFileWriteError: (error: Parameters<typeof formatConfigError>[0]) =>
		printAndFail(error, formatConfigError(error)),
	ConfigValidationFailed: (error: ConfigValidationFailed) => Effect.fail(error),
	ExplicitConfigFileNotFound: (error: Parameters<typeof formatConfigError>[0]) =>
		printAndFail(error, formatConfigError(error)),
	InvalidConfigPath: (error: Parameters<typeof formatConfigError>[0]) =>
		printAndFail(error, formatConfigError(error)),
	InvalidBelfryConfiguration: (error: Parameters<typeof formatConfigError>[0]) =>
		printAndFail(error, formatConfigError(error)),
	InvalidBelfryEnvironment: (error: Parameters<typeof formatConfigError>[0]) =>
		printAndFail(error, formatConfigError(error)),
	InvalidTelemetryEndpoint: (error: Parameters<typeof formatConfigError>[0]) =>
		printAndFail(error, formatConfigError(error)),
	InvalidTelemetryEnvironment: (error: Parameters<typeof formatConfigError>[0]) =>
		printAndFail(error, formatConfigError(error)),
	DaemonLifecycleFailure: (error: DaemonLifecycleFailure) => printAndFail(error, error.message),
	DatabaseOperationFailure: (error: DatabaseOperationFailure) => printAndFail(error, error.message),
	QueryFailure: (error: QueryFailure) => printAndFail(error, error.message, error.command),
	DoctorFoundProblems: (error: DoctorFoundProblems) => Effect.fail(error),
	SkillsFailure: (error: SkillsFailure) => printAndFail(error, error.message),
	WaitTimedOut: (error: WaitTimedOut) => Effect.fail(error),
	WebBrowserFailure: (error: WebBrowserFailure) => printAndFail(error, error.message),
} as const;

// The command parser has already printed what was wrong with the arguments, and the usage.
const handledCliFailureTags = new Set([...Object.keys(handleCliFailure), "ShowHelp"]);

const isHandledCliFailure = (error: unknown): boolean =>
	typeof error === "object" &&
	error !== null &&
	"_tag" in error &&
	typeof (error as { readonly _tag: unknown })._tag === "string" &&
	handledCliFailureTags.has((error as { readonly _tag: string })._tag);

const isAlreadyReportedCliFailure = (cause: Cause.Cause<unknown>): boolean =>
	cause.reasons.length > 0 &&
	cause.reasons.every((reason) => Cause.isFailReason(reason) && isHandledCliFailure(reason.error));

export const reportUnexpectedCliFailure = (cause: Cause.Cause<unknown>) =>
	isAlreadyReportedCliFailure(cause)
		? Effect.failCause(cause)
		: Console.error(`Unexpected Belfry failure:\n${Cause.pretty(cause)}`).pipe(
				Effect.andThen(Effect.failCause(cause)),
			);
