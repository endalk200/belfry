import { Runtime, Schema } from "effect";

/** An expected failure of a telemetry command, with the command that gets the caller past it. */
export class QueryFailure extends Schema.TaggedError<QueryFailure>()("QueryFailure", {
	code: Schema.String,
	message: Schema.String,
	command: Schema.optional(Schema.String),
}) {}

export const WAIT_TIMED_OUT_EXIT_CODE = 3;

/** Nothing matched before `--wait` ran out. The empty result has already been printed. */
export class WaitTimedOut extends Schema.TaggedError<WaitTimedOut>()("WaitTimedOut", {}) {
	readonly [Runtime.errorExitCode] = WAIT_TIMED_OUT_EXIT_CODE;
}

export const invalidArgument = (message: string): QueryFailure =>
	new QueryFailure({ code: "invalid_argument", message });
