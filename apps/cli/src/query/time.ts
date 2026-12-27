import { Effect } from "effect";

import { invalidArgument, type QueryFailure } from "./failure.js";

const unitNs: Readonly<Record<string, bigint>> = {
	ms: 1_000_000n,
	s: 1_000_000_000n,
	m: 60_000_000_000n,
	h: 3_600_000_000_000n,
	d: 86_400_000_000_000n,
};

const durationNs = (text: string): bigint | undefined => {
	const match = text.trim().match(/^(\d+(?:\.\d+)?)\s*(ms|s|m|h|d)$/u);
	const unit = unitNs[match?.[2] ?? ""];
	if (match?.[1] === undefined || unit === undefined) return undefined;
	const [whole = "0", fraction = ""] = match[1].split(".");
	return BigInt(whole) * unit + (BigInt(fraction.padEnd(9, "0").slice(0, 9)) * unit) / 1_000_000_000n;
};

export const parseDuration = (flag: string, text: string): Effect.Effect<bigint, QueryFailure> => {
	const value = durationNs(text);
	return value === undefined
		? Effect.fail(invalidArgument(`${flag} needs a duration such as 500ms, 10s, 5m, 2h, or 1d, but got "${text}".`))
		: Effect.succeed(value);
};

/** Accepts a duration before now, an ISO 8601 time, or Unix nanoseconds as printed in follow-up commands. */
export const parseInstant = (flag: string, text: string, nowNs: bigint): Effect.Effect<bigint, QueryFailure> => {
	const ago = durationNs(text);
	if (ago !== undefined) return Effect.succeed(nowNs - ago);
	const trimmed = text.trim();
	if (/^\d{17,20}$/u.test(trimmed)) return Effect.succeed(BigInt(trimmed));
	if (/^\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2}(?:[.,]\d+)?)?\s*(?:Z|[+-]\d{2}:?\d{2})?)?$/iu.test(trimmed)) {
		// A date alone would otherwise be read as UTC, unlike every other time without an offset.
		const milliseconds = Date.parse(trimmed.length === 10 ? `${trimmed}T00:00` : trimmed.replace(",", "."));
		if (!Number.isNaN(milliseconds)) return Effect.succeed(BigInt(milliseconds) * 1_000_000n);
	}
	return Effect.fail(
		invalidArgument(
			`${flag} needs a duration before now (5m, 2h), an ISO 8601 time (2026-01-31T09:30:00Z), or Unix nanoseconds, but got "${text}".`,
		),
	);
};

export const currentTimeNs = Effect.sync(() => BigInt(Date.now()) * 1_000_000n);

const pad = (value: number, length = 2): string => value.toString().padStart(length, "0");

/** Local time with its offset, in a form that `--since` and `--until` accept. */
export const formatInstant = (nanoseconds: bigint): string => {
	const date = new Date(Number(nanoseconds / 1_000_000n));
	if (Number.isNaN(date.getTime())) return `${nanoseconds} ns`;
	const offset = -date.getTimezoneOffset();
	const magnitude = Math.abs(offset);
	return [
		`${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`,
		`T${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}.${pad(date.getMilliseconds(), 3)}`,
		`${offset < 0 ? "-" : "+"}${pad(Math.floor(magnitude / 60))}:${pad(magnitude % 60)}`,
	].join("");
};

/** A rounded span of time for reading, such as "3 min" or "2 days". */
export const formatRoughDuration = (nanoseconds: bigint): string => {
	const seconds = Math.max(0, Math.round(Number(nanoseconds / 1_000_000n) / 1_000));
	if (seconds < 90) return `${seconds} s`;
	if (seconds < 90 * 60) return `${Math.round(seconds / 60)} min`;
	if (seconds < 48 * 3_600) return `${Math.round(seconds / 3_600)} h`;
	return `${Math.round(seconds / 86_400)} days`;
};
