import type { Check } from "./checks.js";

const signals = ["TRACES", "LOGS"] as const;
/** Where SDKs send OTLP over HTTP when nothing says otherwise. */
const defaultEndpoint = "http://localhost:4318";
const loopbackHosts = new Set(["127.0.0.1", "localhost", "[::1]"]);

/**
 * Checks the standard OTLP variables. They only describe the shell that runs the command: an application can be started
 * elsewhere, or configure its exporter in code.
 */
export const checkEnvironment = (
	environment: Readonly<Record<string, string | undefined>>,
	endpoint: string,
): ReadonlyArray<Check> => {
	const read = (name: string): string | undefined => {
		const value = environment[name]?.trim();
		return value === undefined || value === "" ? undefined : value;
	};
	const problems: Array<Omit<Check, "name" | "status">> = [];
	const problem = (message: string, next: string) => problems.push({ message, next });
	const relevant = Object.keys(environment).filter(
		(name) => /^OTEL_(?:EXPORTER_OTLP_|TRACES_EXPORTER|LOGS_EXPORTER|SDK_DISABLED)/u.test(name) && read(name),
	);
	if (relevant.length === 0) {
		return [
			{
				name: "environment",
				status: "pass",
				message:
					"This shell sets no OTLP exporter variables. That is fine if the application sets its own exporter up.",
			},
		];
	}

	if (read("OTEL_SDK_DISABLED")?.toLowerCase() === "true") {
		problem("OTEL_SDK_DISABLED turns OpenTelemetry off.", "Unset OTEL_SDK_DISABLED.");
	}
	// A signal's own variable replaces the general one, so each general variable matters only to signals without theirs.
	const inheriting = (suffix: string) =>
		signals.filter((signal) => read(`OTEL_EXPORTER_OTLP_${signal}_${suffix}`) === undefined);
	const named = (inherited: ReadonlyArray<string>) => inherited.map((signal) => signal.toLowerCase()).join(" and ");

	const base = read("OTEL_EXPORTER_OTLP_ENDPOINT");
	const usingBase = inheriting("ENDPOINT");
	if (usingBase.length > 0) {
		const next = `Set OTEL_EXPORTER_OTLP_ENDPOINT=${endpoint}`;
		if (!reaches(base ?? defaultEndpoint, endpoint)) {
			problem(
				base === undefined
					? `No endpoint is set for ${named(usingBase)}, so SDKs send to ${defaultEndpoint}, but Belfry receives at ${endpoint}.`
					: `OTEL_EXPORTER_OTLP_ENDPOINT is ${base}, but Belfry receives at ${endpoint}.`,
				next,
			);
		} else if (base !== undefined && new URL(base).pathname !== "/") {
			problem(`OTEL_EXPORTER_OTLP_ENDPOINT is ${base}, but SDKs add the signal path to it themselves.`, next);
		}
	}
	for (const signal of signals) {
		const path = `/v1/${signal.toLowerCase()}`;
		const endpointName = `OTEL_EXPORTER_OTLP_${signal}_ENDPOINT`;
		const specific = read(endpointName);
		if (specific !== undefined && !(reaches(specific, endpoint) && specific.replace(/\/$/u, "").endsWith(path))) {
			problem(
				`${endpointName} is ${specific}, but Belfry receives ${signal.toLowerCase()} at ${endpoint}${path}.`,
				`Set ${endpointName}=${endpoint}${path}`,
			);
		}
		const exporterName = `OTEL_${signal}_EXPORTER`;
		const exporter = read(exporterName);
		if (exporter !== undefined && !exporter.split(",").some((name) => name.trim() === "otlp")) {
			problem(
				`${exporterName} is ${exporter}, so ${signal.toLowerCase()} are not exported over OTLP.`,
				`Set ${exporterName}=otlp`,
			);
		}
	}
	for (const name of [
		...(inheriting("PROTOCOL").length > 0 ? ["OTEL_EXPORTER_OTLP_PROTOCOL"] : []),
		...signals.map((signal) => `OTEL_EXPORTER_OTLP_${signal}_PROTOCOL`),
	]) {
		const protocol = read(name);
		if (protocol !== undefined && protocol !== "http/protobuf" && protocol !== "http/json") {
			problem(`${name} is ${protocol}, but Belfry only receives OTLP over HTTP.`, `Set ${name}=http/protobuf`);
		}
	}

	return problems.length === 0
		? [
				{
					name: "environment",
					status: "pass",
					message: `The OTLP variables in this shell fit Belfry (${relevant.sort().join(", ")}).`,
				},
			]
		: problems.map((found) => ({
				...found,
				name: "environment",
				status: "warning",
				message: `${found.message} This only describes the current shell.`,
			}));
};

const reaches = (value: string, endpoint: string): boolean => {
	if (!URL.canParse(value)) return false;
	const [actual, expected] = [new URL(value), new URL(endpoint)];
	return (
		actual.protocol === "http:" &&
		actual.port === expected.port &&
		(actual.hostname === expected.hostname ||
			(loopbackHosts.has(actual.hostname) && loopbackHosts.has(expected.hostname)))
	);
};
