import {
	type AttributeFilter,
	MAX_ATTRIBUTE_FILTERS,
	MAX_ATTRIBUTE_KEY_LENGTH,
	MAX_QUERY_TEXT_LENGTH,
} from "@belfry/query-api";
import { canonicalSpanId, canonicalTraceId, type SpanId, type TraceId } from "@belfry/telemetry";
import { Effect, Option } from "effect";

import { invalidArgument, type QueryFailure } from "./failure.js";
import { severityNumbers } from "./text.js";

/** Checks the length of optional text here, where the message can name the flag. */
export const checkText = (
	flag: string,
	value: Option.Option<string>,
	maximum = MAX_QUERY_TEXT_LENGTH,
): Effect.Effect<void, QueryFailure> => {
	if (Option.isNone(value)) return Effect.void;
	if (value.value.trim() === "") return Effect.fail(invalidArgument(`${flag} is empty.`));
	return value.value.length > maximum
		? Effect.fail(
				invalidArgument(
					`${flag} can have at most ${maximum.toLocaleString("en-US")} characters, but got ${value.value.length.toLocaleString("en-US")}. Use a short phrase from it.`,
				),
			)
		: Effect.void;
};

export const parseAttributeFilters = Effect.fnUntraced(function* (values: ReadonlyArray<string>) {
	if (values.length > MAX_ATTRIBUTE_FILTERS) {
		return yield* Effect.fail(
			invalidArgument(
				`--attribute can be used at most ${MAX_ATTRIBUTE_FILTERS} times, but got ${values.length}.`,
			),
		);
	}
	return yield* Effect.forEach(values, (value): Effect.Effect<AttributeFilter, QueryFailure> => {
		const match = value.match(/^([^=~]+)(~=|=)(.*)$/su);
		const key = match?.[1]?.trim() ?? "";
		const expected = match?.[3];
		if (key === "" || expected === undefined) {
			return Effect.fail(
				invalidArgument(
					`--attribute needs key=value for an exact match or key~=text for a partial one, but got "${value}".`,
				),
			);
		}
		if (key.length > MAX_ATTRIBUTE_KEY_LENGTH || expected.length > MAX_QUERY_TEXT_LENGTH) {
			return Effect.fail(invalidArgument(`--attribute ${key.slice(0, 80)} is too long to filter by.`));
		}
		return Effect.succeed({ key, operator: match?.[2] === "=" ? "equals" : "contains", value: expected });
	});
});

/** OpenTelemetry gives each named level four numbers, so a name stands for the lowest or the highest of its four. */
export const parseSeverity = (
	flag: string,
	text: string,
	end: "lowest" | "highest",
): Effect.Effect<number, QueryFailure> => {
	const named = severityNumbers[text.toLowerCase()];
	const number =
		named === undefined ? (/^\d{1,2}$/u.test(text) ? Number(text) : 0) : end === "lowest" ? named : named + 3;
	return number >= 1 && number <= 24
		? Effect.succeed(number)
		: Effect.fail(
				invalidArgument(
					`${flag} needs trace, debug, info, warn, error, fatal, or a number from 1 to 24, but got "${text}".`,
				),
			);
};

export const parseTraceId = (text: string): Effect.Effect<TraceId, QueryFailure> =>
	Option.match(Option.fromUndefinedOr(canonicalTraceId(text.trim().toLowerCase())), {
		onNone: () => Effect.fail(invalidArgument(`A trace ID has 32 hexadecimal characters, but got "${text}".`)),
		onSome: Effect.succeed,
	});

export const parseSpanId = (text: string): Effect.Effect<SpanId, QueryFailure> =>
	Option.match(Option.fromUndefinedOr(canonicalSpanId(text.trim().toLowerCase())), {
		onNone: () => Effect.fail(invalidArgument(`A span ID has 16 hexadecimal characters, but got "${text}".`)),
		onSome: Effect.succeed,
	});

/** Repeats an optional flag in a follow-up command. */
export const repeatFlag = (name: string, value: Option.Option<string>): ReadonlyArray<string> =>
	Option.match(value, { onNone: () => [], onSome: (text) => [name, text] });
