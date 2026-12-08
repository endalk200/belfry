import { BelfryConfig, type BelfryConfiguration, DEFAULT_OTLP_HTTP_ENDPOINT } from "@belfry/config";
import * as WebSdk from "@effect/opentelemetry/WebSdk";
import { OTLPLogExporter } from "@opentelemetry/exporter-logs-otlp-http";
import { OTLPTraceExporter } from "@opentelemetry/exporter-trace-otlp-http";
import { SimpleLogRecordProcessor } from "@opentelemetry/sdk-logs";
import { SimpleSpanProcessor } from "@opentelemetry/sdk-trace";
import { Console, Data, Effect, Layer, Logger } from "effect";

import { VERSION } from "../version.js";

export { DEFAULT_OTLP_HTTP_ENDPOINT } from "@belfry/config";

export class TelemetryCollectorUnavailable extends Data.TaggedError("TelemetryCollectorUnavailable")<{
	readonly endpoint: string;
	readonly cause: unknown;
}> {}

export type TelemetryMode = "enabled" | "disabled";

export const withoutConsoleLogger = Logger.layer([], {
	mergeWithExisting: false,
});

const otlpTraceEndpoint = (endpoint: string) => `${endpoint.replace(/\/$/, "")}/v1/traces`;

const checkCollector = (endpoint: string) =>
	Effect.tryPromise({
		try: async () => {
			await fetch(otlpTraceEndpoint(endpoint), {
				method: "OPTIONS",
				signal: AbortSignal.timeout(1_000),
			});

			// Any HTTP response means the collector endpoint is reachable. Export
			// failures such as authentication errors are handled by the exporter.
			return undefined;
		},
		catch: (cause) => new TelemetryCollectorUnavailable({ endpoint, cause }),
	}).pipe(Effect.asVoid);

const makeTelemetryLayer = (endpoint: string) =>
	WebSdk.layer(
		Effect.gen(function* () {
			yield* checkCollector(endpoint);

			return {
				resource: {
					serviceName: "belfry-cli",
					serviceVersion: VERSION,
				},
				spanProcessor: [
					new SimpleSpanProcessor({
						exporter: new OTLPTraceExporter({
							url: otlpTraceEndpoint(endpoint),
						}),
					}),
				],
				logRecordProcessor: [
					new SimpleLogRecordProcessor({
						exporter: new OTLPLogExporter({
							url: `${endpoint.replace(/\/$/, "")}/v1/logs`,
						}),
					}),
				],
				loggerMergeWithExisting: false,
			};
		}),
	);

const unavailableTelemetryFallback = (error: TelemetryCollectorUnavailable) =>
	Layer.effectDiscard(
		Console.error(`Warning: OTLP collector unreachable at ${error.endpoint}; telemetry disabled.`),
	).pipe(Layer.merge(withoutConsoleLogger));

export const telemetryLayerFromMode = (
	mode: TelemetryMode,
	endpoint = DEFAULT_OTLP_HTTP_ENDPOINT,
): Layer.Layer<never> =>
	mode === "enabled"
		? makeTelemetryLayer(endpoint).pipe(
				Layer.catchTag("TelemetryCollectorUnavailable", unavailableTelemetryFallback),
			)
		: withoutConsoleLogger;

export const telemetryLayerFromConfiguration = (config: Pick<BelfryConfiguration, "telemetry">): Layer.Layer<never> =>
	telemetryLayerFromMode(config.telemetry.enabled ? "enabled" : "disabled", config.telemetry.otlpEndpoint);

export const telemetryLayer = Layer.unwrap(
	Effect.gen(function* () {
		const config = yield* BelfryConfig;
		return telemetryLayerFromConfiguration(config);
	}),
);
