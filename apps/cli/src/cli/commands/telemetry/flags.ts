import { Argument, Flag } from "effect/cli";

export const jsonFlag = Flag.Boolean("json").pipe(
	Flag.withDefault(false),
	Flag.withDescription("Print the exact Query API response"),
);

export const rangeFlags = {
	since: Flag.String("since").pipe(
		Flag.withMetavar("time"),
		Flag.withDescription("Start: a duration before now (5m, 2h, 1d) or an ISO 8601 time"),
		Flag.optional,
	),
	until: Flag.String("until").pipe(
		Flag.withMetavar("time"),
		Flag.withDescription("End, in the same forms as --since. Defaults to now"),
		Flag.optional,
	),
};

export const serviceFlag = Flag.String("service").pipe(
	Flag.withMetavar("name"),
	Flag.withDescription("Only this Service: name, namespace/name, or namespace/name@environment. Repeatable"),
	Flag.atLeast(0),
);

export const waitFlag = Flag.String("wait").pipe(
	Flag.withMetavar("duration"),
	Flag.withDescription("Wait this long (10s, 1m) for a first match. Exits with code 3 if nothing matches in time"),
	Flag.optional,
);

export const cursorFlag = Flag.String("cursor").pipe(
	Flag.withMetavar("cursor"),
	Flag.withDescription("Continue from an earlier result. Use the command printed under Next page"),
	Flag.optional,
);

export const limitFlag = (initial: number, noun: string) =>
	Flag.Int("limit").pipe(Flag.withDefault(initial), Flag.withDescription(`Most ${noun} to return`));

export const textFlag = Flag.String("text").pipe(
	Flag.withMetavar("phrase"),
	Flag.withDescription("Words that appear together, in order"),
	Flag.optional,
);

export const attributeFlag = Flag.String("attribute").pipe(
	Flag.withMetavar("filter"),
	Flag.withDescription("key=value for an exact match, key~=text for a partial one. Repeatable"),
	Flag.atLeast(0),
);

export const traceIdArgument = Argument.String("trace-id").pipe(Argument.withDescription("The 32-character trace ID"));
