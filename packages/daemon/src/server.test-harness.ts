import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type BelfryConfiguration, defaultBelfryConfiguration } from "@belfry/config";
import { failingWriterWorkerUrl } from "@belfry/ingestion/test-support";
import { Effect } from "effect";

import { type DaemonServerOptions, startDaemonServer } from "./server.js";

// Written as it happens, so a stalled run still shows the last step it reached.
const logTiming = (step: string) => console.error(`[${performance.now().toFixed(0).padStart(6)} ms] ${step}`);

const fetch: (input: string, init?: RequestInit) => Promise<Response> = async (input, init) => {
	const { host, pathname } = new URL(input);
	const step = `${init?.method ?? "GET"} ${host}${pathname}`;
	logTiming(`${step} started`);
	const response = await globalThis.fetch(input, init);
	logTiming(`${step} -> ${response.status}`);
	return response;
};

// Finalizers run in reverse, so these two bracket the shutdown of the Daemon started between them.
const startTimedDaemon = (name: string, options: DaemonServerOptions) =>
	Effect.gen(function* () {
		yield* Effect.addFinalizer(() => Effect.sync(() => logTiming(`${name} Daemon stopped`)));
		logTiming(`${name} Daemon starting`);
		const daemon = yield* startDaemonServer(options);
		logTiming(`${name} Daemon listening on ${daemon.port}`);
		yield* Effect.addFinalizer(() => Effect.sync(() => logTiming(`${name} Daemon stopping`)));
		return daemon;
	});

const traceId = "4bf92f3577b34da6a3ce929d0e0e4736";
const spanId = "00f067aa0ba902b7";
const stateDirectory = mkdtempSync(join(tmpdir(), "belfry-daemon-"));
// Keep this integration test independent of ignored Vite build output.
const webFixtureRoot = join(stateDirectory, "web");
mkdirSync(join(webFixtureRoot, "assets"), { recursive: true });
writeFileSync(
	join(webFixtureRoot, "index.html"),
	'<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Belfry · Local observability</title></head><body><div id="root"></div><script type="module" src="/assets/test-workspace.js"></script></body></html>',
);
writeFileSync(join(webFixtureRoot, "assets", "test-workspace.js"), "globalThis.__BELFRY_TEST_WORKSPACE__ = true;\n");
const port = await availablePort();
const configuration: BelfryConfiguration = {
	...defaultBelfryConfiguration,
	daemon: {
		...defaultBelfryConfiguration.daemon,
		host: "127.0.0.1",
		port,
		stateDirectory,
		registryPath: join(stateDirectory, "daemon.json"),
		lockPath: join(stateDirectory, "daemon.lock"),
	},
	storage: {
		...defaultBelfryConfiguration.storage,
		databasePath: join(stateDirectory, "telemetry.db"),
	},
	query: {
		...defaultBelfryConfiguration.query,
		cursorSecretPath: join(stateDirectory, "cursor.key"),
		maxLookbackNs: 3_600_000_000_000n,
		maxResults: 100,
	},
	ingestion: {
		...defaultBelfryConfiguration.ingestion,
		maxCompressedBytes: 8_192,
		maxDecompressedBytes: 32_768,
	},
};
writeFileSync(configuration.query.cursorSecretPath, Uint8Array.of(1, 2, 3), { mode: 0o600 });
const degradedStateDirectory = mkdtempSync(join(tmpdir(), "belfry-daemon-degraded-"));
const degradedDatabasePath = join(degradedStateDirectory, "telemetry.db");
mkdirSync(degradedDatabasePath);
const degradedPort = await availablePort();
const degradedConfiguration: BelfryConfiguration = {
	...defaultBelfryConfiguration,
	daemon: {
		...defaultBelfryConfiguration.daemon,
		host: "127.0.0.1",
		port: degradedPort,
		stateDirectory: degradedStateDirectory,
		registryPath: join(degradedStateDirectory, "daemon.json"),
		lockPath: join(degradedStateDirectory, "daemon.lock"),
	},
	storage: { ...defaultBelfryConfiguration.storage, databasePath: degradedDatabasePath },
	query: {
		...defaultBelfryConfiguration.query,
		cursorSecretPath: join(degradedStateDirectory, "cursor.key"),
	},
};
const localhostStateDirectory = mkdtempSync(join(tmpdir(), "belfry-daemon-localhost-"));
const localhostPort = await availablePort();
const localhostConfiguration: BelfryConfiguration = {
	...defaultBelfryConfiguration,
	daemon: {
		...defaultBelfryConfiguration.daemon,
		host: "localhost",
		port: localhostPort,
		stateDirectory: localhostStateDirectory,
		registryPath: join(localhostStateDirectory, "daemon.json"),
		lockPath: join(localhostStateDirectory, "daemon.lock"),
	},
	storage: { ...defaultBelfryConfiguration.storage, databasePath: join(localhostStateDirectory, "telemetry.db") },
	query: {
		...defaultBelfryConfiguration.query,
		cursorSecretPath: join(localhostStateDirectory, "cursor.key"),
	},
};
const failedWriterStateDirectory = mkdtempSync(join(tmpdir(), "belfry-daemon-failed-writer-"));
const failedWriterPort = await availablePort();
const failedWriterConfiguration: BelfryConfiguration = {
	...defaultBelfryConfiguration,
	daemon: {
		...defaultBelfryConfiguration.daemon,
		host: "127.0.0.1",
		port: failedWriterPort,
		stateDirectory: failedWriterStateDirectory,
		registryPath: join(failedWriterStateDirectory, "daemon.json"),
		lockPath: join(failedWriterStateDirectory, "daemon.lock"),
	},
	storage: {
		...defaultBelfryConfiguration.storage,
		databasePath: join(failedWriterStateDirectory, "telemetry.db"),
	},
	ingestion: { ...defaultBelfryConfiguration.ingestion, drainTimeoutMs: 100 },
	query: {
		...defaultBelfryConfiguration.query,
		cursorSecretPath: join(failedWriterStateDirectory, "cursor.key"),
	},
};
const slowQueryStateDirectory = mkdtempSync(join(tmpdir(), "belfry-daemon-slow-query-"));
const slowQueryPort = await availablePort();
const slowQueryConfiguration: BelfryConfiguration = {
	...defaultBelfryConfiguration,
	daemon: {
		...defaultBelfryConfiguration.daemon,
		host: "127.0.0.1",
		port: slowQueryPort,
		stateDirectory: slowQueryStateDirectory,
		registryPath: join(slowQueryStateDirectory, "daemon.json"),
		lockPath: join(slowQueryStateDirectory, "daemon.lock"),
	},
	storage: {
		...defaultBelfryConfiguration.storage,
		databasePath: join(slowQueryStateDirectory, "telemetry.db"),
	},
	query: {
		...defaultBelfryConfiguration.query,
		timeoutMs: 75,
		cursorSecretPath: join(slowQueryStateDirectory, "cursor.key"),
	},
};
const exitingQueryStateDirectory = mkdtempSync(join(tmpdir(), "belfry-daemon-exiting-query-"));
const exitingQueryPort = await availablePort();
const exitingQueryConfiguration: BelfryConfiguration = {
	...defaultBelfryConfiguration,
	daemon: {
		...defaultBelfryConfiguration.daemon,
		host: "127.0.0.1",
		port: exitingQueryPort,
		stateDirectory: exitingQueryStateDirectory,
		registryPath: join(exitingQueryStateDirectory, "daemon.json"),
		lockPath: join(exitingQueryStateDirectory, "daemon.lock"),
	},
	storage: {
		...defaultBelfryConfiguration.storage,
		databasePath: join(exitingQueryStateDirectory, "telemetry.db"),
	},
	query: {
		...defaultBelfryConfiguration.query,
		timeoutMs: 5_000,
		cursorSecretPath: join(exitingQueryStateDirectory, "cursor.key"),
	},
};

const result = await Effect.runPromise(
	Effect.scoped(
		Effect.gen(function* () {
			const daemon = yield* startTimedDaemon("main", { configuration, webRoot: webFixtureRoot });
			const webRoot = yield* Effect.promise(() => fetch(`${daemon.endpoint}/traces`));
			const webRootBody = yield* Effect.promise(() => webRoot.text());
			const webDeepLink = yield* Effect.promise(() => fetch(`${daemon.endpoint}/traces/${traceId}`));
			const assetName = webRootBody.match(/\/assets\/([^"']+\.js)/u)?.[1];
			const webAsset = yield* Effect.promise(() =>
				assetName === undefined ? Promise.resolve(undefined) : fetch(`${daemon.endpoint}/assets/${assetName}`),
			);
			const missingAsset = yield* Effect.promise(() => fetch(`${daemon.endpoint}/assets/not-present.js`));
			const healthResponse = yield* Effect.promise(() => fetch(`${daemon.endpoint}/api/health`));
			const health = (yield* Effect.promise(() => healthResponse.json())) as { live: boolean };
			const otlpResponse = yield* Effect.promise(() =>
				fetch(`${daemon.endpoint}/v1/traces`, {
					method: "POST",
					headers: {
						"content-type": "application/json; charset=utf-8",
						origin: "http://127.0.0.1:3000",
					},
					body: JSON.stringify(tracePayload()),
				}),
			);
			const otlpBody = yield* Effect.promise(() => otlpResponse.text());
			const otlpPreflight = yield* Effect.promise(() =>
				fetch(`${daemon.endpoint}/v1/traces`, {
					method: "OPTIONS",
					headers: {
						origin: "http://127.0.0.1:3000",
						"access-control-request-method": "POST",
						"access-control-request-headers": "content-type,content-encoding",
					},
				}),
			);
			const foreignOrigin = yield* Effect.promise(() =>
				fetch(`${daemon.endpoint}/v1/traces`, {
					method: "OPTIONS",
					headers: {
						origin: "https://example.com",
						"access-control-request-method": "POST",
					},
				}),
			);
			const foreignHost = yield* Effect.promise(() =>
				fetch(`${daemon.endpoint}/api/health`, { headers: { host: "example.com" } }),
			);
			const logOtlpResponse = yield* Effect.promise(() =>
				fetch(`${daemon.endpoint}/v1/logs`, {
					method: "POST",
					headers: { "content-type": "application/json" },
					body: JSON.stringify(logPayload()),
				}),
			);
			const traceResponse = yield* Effect.promise(() =>
				fetch(`${daemon.endpoint}/api/traces/search`, {
					method: "POST",
					headers: { "content-type": "application/json" },
					body: JSON.stringify({
						fromNs: "1781419000000000000",
						toNs: "1781421000000000000",
						services: [],
						attributes: [],
						sort: "newest",
						limit: 100,
					}),
				}),
			);
			const tracePage = (yield* Effect.promise(() => traceResponse.json())) as {
				items: ReadonlyArray<{ traceId: string }>;
			};
			const servicesFirst = (yield* Effect.promise(() =>
				fetch(
					`${daemon.endpoint}/api/services?fromNs=1781419000000000000&toNs=1781421000000000000&limit=1`,
				).then((response) => response.json()),
			)) as { items: ReadonlyArray<unknown>; nextCursor?: string; truncated: boolean };
			const servicesSecond = (yield* Effect.promise(() =>
				fetch(
					`${daemon.endpoint}/api/services?fromNs=1781419000000000000&toNs=1781421000000000000&limit=1&cursor=${encodeURIComponent(servicesFirst.nextCursor ?? "")}`,
				).then((response) => response.json()),
			)) as { items: ReadonlyArray<unknown>; truncated: boolean };
			const invalidServiceLimit = yield* Effect.promise(() =>
				fetch(`${daemon.endpoint}/api/services?fromNs=1781419000000000000&toNs=1781421000000000000&limit=0`),
			);
			const invalidServiceLimitBody = (yield* Effect.promise(() => invalidServiceLimit.json())) as {
				code: string;
				message: string;
			};
			const traceLogsFirst = (yield* Effect.promise(() =>
				fetch(`${daemon.endpoint}/api/traces/${traceId}/logs?limit=1`).then((response) => response.json()),
			)) as { items: ReadonlyArray<{ id: string }>; nextCursor?: string; truncated: boolean };
			const traceLogsSecond = (yield* Effect.promise(() =>
				fetch(
					`${daemon.endpoint}/api/traces/${traceId}/logs?limit=1&cursor=${encodeURIComponent(traceLogsFirst.nextCursor ?? "")}`,
				).then((response) => response.json()),
			)) as { items: ReadonlyArray<{ id: string }>; truncated: boolean };
			const otherSpanTraceLogs = (yield* Effect.promise(() =>
				fetch(`${daemon.endpoint}/api/traces/${traceId}/logs?limit=100&spanId=ffffffffffffffff`).then(
					(response) => response.json(),
				),
			)) as { items: ReadonlyArray<{ id: string }> };
			const configuredLimit = yield* Effect.promise(() =>
				fetch(`${daemon.endpoint}/api/traces/search`, {
					method: "POST",
					headers: { "content-type": "application/json" },
					body: JSON.stringify({
						fromNs: "1781419000000000000",
						toNs: "1781421000000000000",
						services: [],
						attributes: [],
						sort: "newest",
						limit: 101,
					}),
				}),
			);
			const configuredLookback = yield* Effect.promise(() =>
				fetch(`${daemon.endpoint}/api/logs/search`, {
					method: "POST",
					headers: { "content-type": "application/json" },
					body: JSON.stringify({
						fromNs: "1781410000000000000",
						toNs: "1781421000000000000",
						services: [],
						attributes: [],
						sort: "newest",
						limit: 100,
					}),
				}),
			);
			const invertedServicesRange = yield* Effect.promise(() =>
				fetch(`${daemon.endpoint}/api/services?fromNs=20&toNs=10&limit=100`),
			);
			const malformed = yield* Effect.promise(() =>
				fetch(`${daemon.endpoint}/v1/traces`, {
					method: "POST",
					headers: { "content-type": "application/x-protobuf" },
					body: Uint8Array.of(0xff, 0xff),
				}),
			);
			const unsupported = yield* Effect.promise(() =>
				fetch(`${daemon.endpoint}/v1/logs`, {
					method: "POST",
					headers: { "content-type": "text/plain" },
					body: "hello",
				}),
			);
			const oversized = yield* Effect.promise(() =>
				fetch(`${daemon.endpoint}/v1/logs`, {
					method: "POST",
					headers: { "content-type": "application/json", connection: "close" },
					body: new Uint8Array(8_193),
				}),
			);
			const chunkedOversized = yield* Effect.promise(() =>
				fetch(`${daemon.endpoint}/v1/logs`, {
					method: "POST",
					headers: { "content-type": "application/json", connection: "close" },
					body: new ReadableStream<Uint8Array>({
						start(controller) {
							controller.enqueue(new Uint8Array(4_097));
							controller.enqueue(new Uint8Array(4_096));
							controller.close();
						},
					}),
				}),
			);
			// Rejection diagnostics are persisted asynchronously so error responses stay fast under load. Wait for the last
			// of the four instead of for a fixed time, which a busy machine can exceed.
			const readIngestionStats = Effect.promise(async () => {
				const response = await fetch(`${daemon.endpoint}/api/ingestion/stats`);
				const body = await response.text();
				if (body === "") throw new Error(`Ingestion stats returned ${response.status} with an empty body.`);
				return JSON.parse(body) as {
					rejectedRequests: string;
					decodeErrors: string;
					droppedDiagnostics: string;
					writeLatencyP95Ms: number;
				};
			});
			let ingestionStats = yield* readIngestionStats;
			for (let attempt = 0; attempt < 100 && Number(ingestionStats.rejectedRequests) < 4; attempt += 1) {
				yield* Effect.sleep(50);
				ingestionStats = yield* readIngestionStats;
			}
			const diagnosticToNs = BigInt(Date.now()) * 1_000_000n;
			const diagnosticFromNs = diagnosticToNs - 60_000_000_000n;
			const diagnostics = (yield* Effect.promise(() =>
				fetch(
					`${daemon.endpoint}/api/ingestion/diagnostics?fromNs=${diagnosticFromNs}&toNs=${diagnosticToNs}&limit=100`,
				).then((response) => response.json()),
			)) as { items: ReadonlyArray<{ code: string }> };
			const diagnosticsFirst = (yield* Effect.promise(() =>
				fetch(
					`${daemon.endpoint}/api/ingestion/diagnostics?fromNs=${diagnosticFromNs}&toNs=${diagnosticToNs}&limit=1`,
				).then((response) => response.json()),
			)) as { items: ReadonlyArray<unknown>; nextCursor?: string; truncated: boolean };
			const diagnosticsSecond = (yield* Effect.promise(() =>
				fetch(
					`${daemon.endpoint}/api/ingestion/diagnostics?fromNs=${diagnosticFromNs}&toNs=${diagnosticToNs}&limit=1&cursor=${encodeURIComponent(diagnosticsFirst.nextCursor ?? "")}`,
				).then((response) => response.json()),
			)) as { items: ReadonlyArray<unknown>; truncated: boolean };
			const openapi = (yield* Effect.promise(() =>
				fetch(`${daemon.endpoint}/openapi.json`).then((r) => r.json()),
			)) as {
				paths: Record<string, unknown>;
			};
			const removedDocs = yield* Effect.promise(() => fetch(`${daemon.endpoint}/docs/belfry-debug`));
			const removedDocsApi = yield* Effect.promise(() => fetch(`${daemon.endpoint}/api/docs`));
			// Bun closes over-limit request bodies at the adapter boundary. Keep these last for this
			// endpoint so a pooled test connection cannot obscure unrelated response assertions.
			const oversizedQuery = yield* Effect.promise(() =>
				fetch(`${daemon.endpoint}/api/traces/search`, {
					method: "POST",
					headers: { "content-type": "application/json" },
					body: new Uint8Array(1_048_577),
				}),
			);
			const chunkedOversizedQuery = yield* Effect.promise(() =>
				fetch(`${daemon.endpoint}/api/traces/search`, {
					method: "POST",
					headers: { "content-type": "application/json" },
					body: new ReadableStream<Uint8Array>({
						start(controller) {
							controller.enqueue(new Uint8Array(524_289));
							controller.enqueue(new Uint8Array(524_288));
							controller.close();
						},
					}),
				}),
			);
			const localhostDaemon = yield* startTimedDaemon("localhost", { configuration: localhostConfiguration });
			const localhostHealth = (yield* Effect.promise(() =>
				fetch(`${localhostDaemon.endpoint}/api/health`).then((response) => response.json()),
			)) as { daemon?: { endpoint?: string } };
			const degradedDaemon = yield* startTimedDaemon("degraded", { configuration: degradedConfiguration });
			const degradedHealthResponse = yield* Effect.promise(() => fetch(`${degradedDaemon.endpoint}/api/health`));
			const degradedHealth = (yield* Effect.promise(() => degradedHealthResponse.json())) as {
				status: string;
				writerReady: boolean;
				readsAvailable: boolean;
			};
			const degradedQuery = yield* Effect.promise(() =>
				fetch(`${degradedDaemon.endpoint}/api/traces/search`, {
					method: "POST",
					headers: { "content-type": "application/json" },
					body: JSON.stringify({
						fromNs: "1781419000000000000",
						toNs: "1781421000000000000",
						services: [],
						attributes: [],
						sort: "newest",
						limit: 100,
					}),
				}),
			);
			const degradedQueryBody = (yield* Effect.promise(() => degradedQuery.json())) as {
				code: string;
				message: string;
			};
			const degradedStats = yield* Effect.promise(() => fetch(`${degradedDaemon.endpoint}/api/ingestion/stats`));
			const degradedStatsBody = (yield* Effect.promise(() => degradedStats.json())) as { code: string };
			const degradedOtlp = yield* Effect.promise(() =>
				fetch(`${degradedDaemon.endpoint}/v1/traces`, {
					method: "POST",
					headers: { "content-type": "application/json" },
					body: JSON.stringify(tracePayload()),
				}),
			);
			const failedWriterDaemon = yield* startTimedDaemon("failed-writer", {
				configuration: failedWriterConfiguration,
				ingestionWorkerUrl: failingWriterWorkerUrl,
			});
			const failedWriterOtlp = yield* Effect.promise(() =>
				fetch(`${failedWriterDaemon.endpoint}/v1/traces`, {
					method: "POST",
					headers: { "content-type": "application/json" },
					body: JSON.stringify(tracePayload()),
				}),
			);
			const failedWriterHealth = (yield* Effect.promise(() =>
				fetch(`${failedWriterDaemon.endpoint}/api/health`).then((response) => response.json()),
			)) as { status: string; writerReady: boolean; message?: string };
			const slowQueryDaemon = yield* startTimedDaemon("slow-query", {
				configuration: slowQueryConfiguration,
				queryWorkerUrl: new URL("./test-support/slow-query-worker.ts", import.meta.url),
			});
			const slowQueryStartedAt = performance.now();
			const slowQueryPromise = fetch(`${slowQueryDaemon.endpoint}/api/traces/search`, {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({
					fromNs: "1",
					toNs: "2",
					services: [],
					attributes: [],
					sort: "newest",
					limit: 1,
				}),
			});
			yield* Effect.sleep(10);
			const responsiveHealthStartedAt = performance.now();
			const responsiveHealth = yield* Effect.promise(() => fetch(`${slowQueryDaemon.endpoint}/api/health`));
			const responsiveHealthDurationMs = performance.now() - responsiveHealthStartedAt;
			const slowQuery = yield* Effect.promise(() => slowQueryPromise);
			const slowQueryDurationMs = performance.now() - slowQueryStartedAt;
			const slowQueryBody = (yield* Effect.promise(() => slowQuery.json())) as { code: string };
			const restartedQuery = yield* Effect.promise(() =>
				fetch(`${slowQueryDaemon.endpoint}/api/logs/search`, {
					method: "POST",
					headers: { "content-type": "application/json" },
					body: JSON.stringify({
						fromNs: "1",
						toNs: "2",
						services: [],
						attributes: [],
						sort: "newest",
						limit: 1,
					}),
				}),
			);
			const restartedQueryBody = (yield* Effect.promise(() => restartedQuery.json())) as {
				items: ReadonlyArray<unknown>;
			};
			const exitingQueryDaemon = yield* startTimedDaemon("exiting-query", {
				configuration: exitingQueryConfiguration,
				queryWorkerUrl: new URL("./test-support/exiting-query-worker.ts", import.meta.url),
			});
			const searchExitingQueryDaemon = (signal: "traces" | "logs") =>
				Effect.promise(() =>
					fetch(`${exitingQueryDaemon.endpoint}/api/${signal}/search`, {
						method: "POST",
						headers: { "content-type": "application/json" },
						body: JSON.stringify({
							fromNs: "1",
							toNs: "2",
							services: [],
							attributes: [],
							sort: "newest",
							limit: 1,
						}),
					}),
				);
			const exitedQueryStartedAt = performance.now();
			const exitedQuery = yield* searchExitingQueryDaemon("traces");
			const exitedQueryDurationMs = performance.now() - exitedQueryStartedAt;
			const exitedQueryBody = (yield* Effect.promise(() => exitedQuery.json())) as { code: string };
			const queryAfterExit = yield* searchExitingQueryDaemon("logs");

			return {
				host: daemon.host,
				localhostHost: localhostDaemon.host,
				localhostEndpoint: localhostDaemon.endpoint,
				localhostHealthEndpoint: localhostHealth.daemon?.endpoint,
				webStatus: webRoot.status,
				cursorSecretBytes: readFileSync(configuration.query.cursorSecretPath).byteLength,
				webHasWorkbench: webRootBody.includes("Belfry · Local observability"),
				webHasInterfacePreferences:
					webRootBody.includes("data-refresh-interval-ms=") &&
					webRootBody.includes("data-default-range-minutes="),
				webDeepLinkStatus: webDeepLink.status,
				webAssetStatus: webAsset?.status,
				webAssetImmutable: webAsset?.headers.get("cache-control")?.includes("immutable"),
				missingAssetStatus: missingAsset.status,
				healthStatus: healthResponse.status,
				healthLive: health.live,
				otlpStatus: otlpResponse.status,
				otlpCorsOrigin: otlpResponse.headers.get("access-control-allow-origin"),
				otlpPreflightStatus: otlpPreflight.status,
				otlpPreflightOrigin: otlpPreflight.headers.get("access-control-allow-origin"),
				otlpPreflightMethods: otlpPreflight.headers.get("access-control-allow-methods"),
				otlpPreflightHeaders: otlpPreflight.headers.get("access-control-allow-headers"),
				foreignOriginStatus: foreignOrigin.status,
				foreignOriginCors: foreignOrigin.headers.get("access-control-allow-origin"),
				foreignHostStatus: foreignHost.status,
				logOtlpStatus: logOtlpResponse.status,
				otlpBody,
				traceCount: tracePage.items.length,
				traceId: tracePage.items[0]?.traceId,
				servicesFirstCount: servicesFirst.items.length,
				servicesFirstTruncated: servicesFirst.truncated,
				servicesHasCursor: typeof servicesFirst.nextCursor === "string",
				servicesSecondCount: servicesSecond.items.length,
				servicesSecondTruncated: servicesSecond.truncated,
				invalidServiceLimitStatus: invalidServiceLimit.status,
				invalidServiceLimitCode: invalidServiceLimitBody.code,
				invalidServiceLimitMessage: invalidServiceLimitBody.message,
				traceLogsFirstCount: traceLogsFirst.items.length,
				traceLogsFirstTruncated: traceLogsFirst.truncated,
				traceLogsHasCursor: typeof traceLogsFirst.nextCursor === "string",
				traceLogsSecondCount: traceLogsSecond.items.length,
				traceLogsSecondTruncated: traceLogsSecond.truncated,
				otherSpanTraceLogCount: otherSpanTraceLogs.items.length,
				configuredLimitStatus: configuredLimit.status,
				configuredLookbackStatus: configuredLookback.status,
				oversizedQueryStatus: oversizedQuery.status,
				chunkedOversizedQueryStatus: chunkedOversizedQuery.status,
				invertedServicesRangeStatus: invertedServicesRange.status,
				malformedStatus: malformed.status,
				malformedCorsOrigin: malformed.headers.get("access-control-allow-origin"),
				unsupportedStatus: unsupported.status,
				unsupportedCorsOrigin: unsupported.headers.get("access-control-allow-origin"),
				oversizedStatus: oversized.status,
				oversizedCorsOrigin: oversized.headers.get("access-control-allow-origin"),
				chunkedOversizedStatus: chunkedOversized.status,
				rejectedRequests: ingestionStats.rejectedRequests,
				decodeErrors: ingestionStats.decodeErrors,
				droppedDiagnostics: ingestionStats.droppedDiagnostics,
				writeLatencyP95Ms: ingestionStats.writeLatencyP95Ms,
				diagnosticCodes: diagnostics.items.map((diagnostic) => diagnostic.code).sort(),
				diagnosticsFirstCount: diagnosticsFirst.items.length,
				diagnosticsFirstTruncated: diagnosticsFirst.truncated,
				diagnosticsHasCursor: typeof diagnosticsFirst.nextCursor === "string",
				diagnosticsSecondCount: diagnosticsSecond.items.length,
				openapiHasTraceSearch: Object.hasOwn(openapi.paths, "/api/traces/search"),
				removedDocsStatus: removedDocs.status,
				removedDocsApiStatus: removedDocsApi.status,
				degradedHealthStatus: degradedHealthResponse.status,
				degradedStatus: degradedHealth.status,
				degradedWriterReady: degradedHealth.writerReady,
				degradedReadsAvailable: degradedHealth.readsAvailable,
				degradedQueryStatus: degradedQuery.status,
				degradedQueryCode: degradedQueryBody.code,
				degradedQueryMessage: degradedQueryBody.message,
				degradedStatsStatus: degradedStats.status,
				degradedStatsCode: degradedStatsBody.code,
				degradedOtlpStatus: degradedOtlp.status,
				failedWriterOtlpStatus: failedWriterOtlp.status,
				failedWriterHealthStatus: failedWriterHealth.status,
				failedWriterReady: failedWriterHealth.writerReady,
				failedWriterMessage: failedWriterHealth.message,
				slowQueryStatus: slowQuery.status,
				slowQueryCode: slowQueryBody.code,
				slowQueryDurationMs,
				responsiveHealthStatus: responsiveHealth.status,
				responsiveHealthDurationMs,
				restartedQueryStatus: restartedQuery.status,
				restartedQueryCount: restartedQueryBody.items.length,
				exitedQueryStatus: exitedQuery.status,
				exitedQueryCode: exitedQueryBody.code,
				exitedQueryDurationMs,
				queryAfterExitStatus: queryAfterExit.status,
			};
		}),
	),
).finally(() => {
	for (const directory of [
		stateDirectory,
		degradedStateDirectory,
		localhostStateDirectory,
		failedWriterStateDirectory,
		slowQueryStateDirectory,
		exitingQueryStateDirectory,
	]) {
		rmSync(directory, { recursive: true, force: true });
	}
});

console.log(`BELFRY_TEST_RESULT=${JSON.stringify(result)}`);

function tracePayload() {
	return {
		resourceSpans: [
			{
				resource: {
					attributes: [
						{ key: "service.namespace", value: { stringValue: "tests" } },
						{ key: "service.name", value: { stringValue: "daemon" } },
						{ key: "deployment.environment.name", value: { stringValue: "integration" } },
					],
				},
				scopeSpans: [
					{
						scope: { name: "integration" },
						spans: [
							{
								traceId,
								spanId,
								name: "GET /daemon",
								kind: 2,
								startTimeUnixNano: "1781420000000000001",
								endTimeUnixNano: "1781420000001000001",
								status: { code: 1 },
							},
						],
					},
				],
			},
		],
	};
}

function logPayload() {
	return {
		resourceLogs: [
			{
				resource: { attributes: [{ key: "service.name", value: { stringValue: "daemon" } }] },
				scopeLogs: [
					{
						scope: { name: "integration" },
						logRecords: [
							{
								timeUnixNano: "1781420000000500001",
								body: { stringValue: "first correlated log" },
								traceId,
								spanId,
							},
							{
								timeUnixNano: "1781420000000600001",
								body: { stringValue: "second correlated log" },
								traceId,
								spanId,
							},
						],
					},
				],
			},
		],
	};
}

function availablePort(): Promise<number> {
	return new Promise((resolve, reject) => {
		const server = createServer();
		server.once("error", reject);
		server.listen(0, "127.0.0.1", () => {
			const address = server.address();
			if (address === null || typeof address === "string") {
				server.close();
				reject(new Error("Could not allocate an integration test port."));
				return;
			}
			server.close((error) => (error === undefined ? resolve(address.port) : reject(error)));
		});
	});
}
