import type { OtlpAnyValue, ServiceIdentity, TelemetryAttributes } from "@belfry/telemetry";

/**
 * Telemetry is written by the software under test. Escaping control characters keeps a logged escape sequence from
 * moving the cursor or restyling the terminal, and shows an agent exactly what was recorded.
 */
export const escapeControls = (text: string): string =>
	text.replace(
		// biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are what this removes.
		/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/gu,
		(character) => `\\u${character.charCodeAt(0).toString(16).padStart(4, "0")}`,
	);

/** Fits recorded text on one line. An ellipsis marks anything left out. */
export const oneLine = (text: string, maxCharacters = 240): string => {
	const lines = text.split(/\r\n|\r|\n/u).filter((line) => line.trim() !== "");
	const characters = [...escapeControls((lines[0] ?? "").trim())];
	if (characters.length > maxCharacters) return `${characters.slice(0, maxCharacters - 1).join("")}…`;
	return lines.length > 1 ? `${characters.join("")} …` : characters.join("");
};

/** Recorded text in full, with every line after the first indented to stay under its label. */
export const block = (text: string, indent: string): string =>
	escapeControls(text.replace(/\r\n|\r/gu, "\n"))
		.replace(/\n+$/u, "")
		.replaceAll("\n", `\n${indent}`);

/** The form that `--service` accepts: `namespace/name@environment`, without the parts a Service lacks. */
export const serviceName = ({ environment, name, namespace }: ServiceIdentity): string =>
	`${namespace === undefined ? "" : `${namespace}/`}${name}${environment === undefined ? "" : `@${environment}`}`;

export const plainValue = (value: OtlpAnyValue): string => {
	switch (value.type) {
		case "string":
			return value.value;
		case "empty":
			return "(empty)";
		default:
			return JSON.stringify(jsonValue(value)) ?? "";
	}
};

const jsonValue = (value: OtlpAnyValue): unknown => {
	switch (value.type) {
		case "empty":
			return null;
		case "integer":
			return Number.isSafeInteger(Number(value.value)) ? Number(value.value) : value.value.toString();
		case "double":
			return Number.isFinite(value.value) ? value.value : String(value.value);
		case "bytes":
			return `base64:${Buffer.from(value.value).toString("base64")}`;
		case "array":
			return value.value.map(jsonValue);
		case "key-value-list":
			return Object.fromEntries(Object.entries(value.value).map(([key, item]) => [key, jsonValue(item)]));
		default:
			return value.value;
	}
};

export const attributeLines = (attributes: TelemetryAttributes, indent: string): ReadonlyArray<string> =>
	Object.entries(attributes).map(
		([key, value]) => `${indent}${escapeControls(key)}: ${block(plainValue(value), `${indent}  `)}`,
	);

const severityRanges = [
	[21, "FATAL"],
	[17, "ERROR"],
	[13, "WARN"],
	[9, "INFO"],
	[5, "DEBUG"],
	[1, "TRACE"],
] as const;

export const severityNumbers: Readonly<Record<string, number>> = Object.fromEntries(
	severityRanges.map(([number, name]) => [name.toLowerCase(), number]),
);

export const severityLabel = (number: number | undefined, text: string | undefined): string =>
	severityRanges.find(([minimum]) => number !== undefined && number >= minimum)?.[1] ??
	(text === undefined || text.trim() === "" ? "LOG" : oneLine(text, 20).toUpperCase());

export const count = (value: number, noun: string, plural = `${noun}s`): string =>
	`${value.toLocaleString("en-US")} ${value === 1 ? noun : plural}`;

/** A command that can be pasted into a POSIX shell. */
export const shellCommand = (parts: ReadonlyArray<string>): string =>
	parts.map((part) => (/^[\w@%+=:,./-]+$/u.test(part) ? part : `'${part.replaceAll("'", "'\\''")}'`)).join(" ");

export type Emphasis = { readonly failure: (text: string) => string; readonly quiet: (text: string) => string };

export const plainEmphasis: Emphasis = { failure: (text) => text, quiet: (text) => text };
export const colorEmphasis: Emphasis = {
	failure: (text) => `\u001b[1;31m${text}\u001b[0m`,
	quiet: (text) => `\u001b[2m${text}\u001b[0m`,
};
