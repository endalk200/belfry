import { makeBelfryClient } from "@belfry/query-api";
import { makeWorkspaceDataSource, type WorkspaceDataSource } from "@belfry/workspace";
import { Effect } from "effect";

export const connectWebWorkspace = async (endpoint: string, maxResults: number): Promise<WorkspaceDataSource> =>
	makeWorkspaceDataSource(await Effect.runPromise(makeBelfryClient(endpoint)), maxResults);
