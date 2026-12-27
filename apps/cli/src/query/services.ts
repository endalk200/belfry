import type { ServiceSummary } from "@belfry/query-api";
import { type ServiceIdentity, serviceIdentityKey } from "@belfry/telemetry";

import { serviceName } from "./text.js";

export type ServiceSelection = {
	readonly matched: ReadonlyArray<ServiceIdentity>;
	readonly summaries: ReadonlyArray<ServiceSummary>;
	readonly unmatched: ReadonlyArray<string>;
};

/**
 * Matches `--service` values against the Services that sent telemetry. A name selects every Service that has it, so an
 * agent need not know the namespace and environment before it has seen them.
 */
export const selectServices = (
	requested: ReadonlyArray<string>,
	seen: ReadonlyArray<ServiceSummary>,
): ServiceSelection => {
	const matched = new Map<string, ServiceSummary>();
	const unmatched: Array<string> = [];
	for (const value of new Set(requested)) {
		const matches = seen.filter(({ service }) => names(service).includes(value));
		if (matches.length === 0) unmatched.push(value);
		for (const summary of matches) matched.set(serviceIdentityKey(summary.service), summary);
	}
	// Sorted because a cursor belongs to one exact query, including the order of its Services.
	const summaries = [...matched].sort(([left], [right]) => (left < right ? -1 : 1)).map(([, summary]) => summary);
	return { matched: summaries.map(({ service }) => service), summaries, unmatched };
};

/** Puts Services whose name contains the requested one, or the reverse, ahead of the rest. */
export const similarFirst = (
	requested: string,
	services: ReadonlyArray<ServiceSummary>,
): ReadonlyArray<ServiceSummary> => {
	const wanted = requested.toLowerCase();
	const similar = ({ service }: ServiceSummary) => {
		const full = serviceName(service).toLowerCase();
		return full.includes(wanted) || wanted.includes(service.name.toLowerCase());
	};
	return [...services.filter(similar), ...services.filter((summary) => !similar(summary))];
};

const names = ({ environment, name, namespace }: ServiceIdentity): ReadonlyArray<string> => [
	name,
	serviceName({ name, namespace }),
	serviceName({ name, environment }),
	serviceName({ name, namespace, environment }),
];
