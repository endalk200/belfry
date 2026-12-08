import { Effect } from "effect";
import { FetchHttpClient } from "effect/http";
import { HttpApiClient } from "effect/http-api";

import { BelfryApi } from "./api.js";

export type BelfryClient = HttpApiClient.ForApi<typeof BelfryApi>;

export const makeBelfryClient = (endpoint: string): Effect.Effect<BelfryClient> =>
	HttpApiClient.make(BelfryApi, { baseUrl: endpoint }).pipe(Effect.provide(FetchHttpClient.layer));
