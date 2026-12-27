import { BelfryConfig, type BelfryConfiguration } from "@belfry/config";
import { DaemonManager, daemonServiceVersion } from "@belfry/daemon/lifecycle";
import {
	type BelfryClient,
	InvalidQuery,
	makeBelfryClient,
	QueryRecordNotFound,
	QueryUnavailable,
	type ServiceSummary,
} from "@belfry/query-api";
import { Console, Effect } from "effect";
import type { HttpClientResponse } from "effect/http";

import { VERSION } from "../version.js";
import { QueryFailure } from "./failure.js";

/** A decoded Query API result with the exact body it was read from. */
export type Answer<A> = { readonly value: A; readonly body: string };

export type Connection = {
	readonly endpoint: string;
	readonly configuration: BelfryConfiguration;
	readonly ask: <A, E>(
		request: (client: BelfryClient) => Effect.Effect<readonly [A, HttpClientResponse.HttpClientResponse], E>,
	) => Effect.Effect<Answer<A>, QueryFailure>;
	readonly services: (range: {
		readonly fromNs: bigint;
		readonly toNs: bigint;
	}) => Effect.Effect<ReadonlyArray<ServiceSummary>, QueryFailure>;
};

/** The response mode every request uses, so `--json` can print what the Daemon sent. */
export const withBody = { responseMode: "decoded-and-response" } as const;

/** Connects to the running Daemon, whichever version it is, or starts one. */
export const connect: Effect.Effect<
	Connection,
	QueryFailure | import("@belfry/daemon/lifecycle").DaemonLifecycleFailure,
	BelfryConfig | DaemonManager
> = Effect.gen(function* () {
	const configuration = yield* BelfryConfig;
	const manager = yield* DaemonManager;
	const { registry, started } = yield* manager.adoptAnyVersion;
	if (started) {
		yield* Console.error(
			"Belfry was not running, so it was started. Telemetry sent while it was stopped was not received: run the operation again.",
		);
	}
	return yield* connectTo(registry.endpoint, daemonServiceVersion(registry), configuration);
});

export const connectTo = (
	endpoint: string,
	daemonVersion: string | undefined,
	configuration: BelfryConfiguration,
): Effect.Effect<Connection> =>
	Effect.map(makeBelfryClient(endpoint), (client) => {
		const ask: Connection["ask"] = (request) =>
			request(client).pipe(
				Effect.flatMap(([value, response]) => Effect.map(response.text, (body) => ({ value, body }))),
				// The Daemon has its own query deadline. This one covers a Daemon that stops answering at all.
				Effect.timeoutOrElse({
					duration: configuration.query.timeoutMs + 5_000,
					orElse: () =>
						Effect.fail(
							new QueryFailure({
								code: "daemon_unresponsive",
								message: `The Belfry Daemon at ${endpoint} did not answer in time.`,
								command: "belfry doctor",
							}),
						),
				}),
				Effect.mapError((error) => queryFailure(error, endpoint, daemonVersion)),
			);
		const services: Connection["services"] = (range) =>
			Effect.gen(function* () {
				const found: Array<ServiceSummary> = [];
				let cursor: string | undefined;
				do {
					const { value } = yield* ask((api) =>
						api.services.listServices({
							...withBody,
							query: { ...range, limit: 100, ...(cursor === undefined ? {} : { cursor }) },
						}),
					);
					found.push(...value.items);
					cursor = value.nextCursor;
				} while (cursor !== undefined && found.length < 1_000);
				return found;
			});
		return { endpoint, configuration, ask, services };
	});

const queryFailure = (error: unknown, endpoint: string, daemonVersion: string | undefined): QueryFailure => {
	if (error instanceof QueryFailure) return error;
	const versions =
		daemonVersion === VERSION
			? ""
			: ` The running Daemon is Belfry ${daemonVersion ?? "from an early release"}, and this command is ${VERSION}.`;
	if (error instanceof InvalidQuery) {
		return new QueryFailure({ code: error.code, message: `${error.message}${versions}` });
	}
	if (error instanceof QueryRecordNotFound) {
		return new QueryFailure({
			code: error.code,
			message: `${error.message} It may have passed the retention limit, or not have arrived yet.`,
		});
	}
	if (error instanceof QueryUnavailable) {
		return new QueryFailure({ code: error.code, message: error.message, command: "belfry doctor" });
	}
	if (isTransportFailure(error)) {
		return new QueryFailure({
			code: "daemon_unreachable",
			message: `Lost the connection to the Belfry Daemon at ${endpoint}.`,
			command: "belfry doctor",
		});
	}
	return new QueryFailure({
		code: "daemon_incompatible",
		message: `The Belfry Daemon at ${endpoint} cannot answer this command.${versions} Restarting it with this version briefly interrupts anyone using it.`,
		command: "belfry daemon restart",
	});
};

const isTransportFailure = (error: unknown): boolean => {
	if (typeof error !== "object" || error === null || !("reason" in error)) return false;
	const { reason } = error;
	return typeof reason === "object" && reason !== null && "_tag" in reason && reason._tag === "TransportError";
};
