import { makeWorkspaceSession } from "@belfry/workspace";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";

import { browserHost } from "./browser-host.js";
import { connectWebWorkspace } from "./data-source.js";
import { TelemetryWorkbench } from "./workbench.js";
import "@fontsource-variable/geist";
import "@fontsource-variable/geist-mono";
import "./styles.css";
import "./results.css";
import "./trace.css";
import "./inspector.css";

const root = document.getElementById("root");
if (root === null) throw new Error("Belfry web root is missing");

const endpoint = window.location.origin;
const maxResults = parsePositiveInteger(root.dataset.queryMaxResults, 500);
const maxLookbackMinutes = parsePositiveInteger(root.dataset.queryMaxLookbackMinutes, 10_080);
const session = makeWorkspaceSession({
	host: browserHost,
	connect: () => connectWebWorkspace(endpoint, maxResults),
	refreshIntervalMs: parsePositiveInteger(root.dataset.refreshIntervalMs, 2_000),
	defaultRangeMinutes: parsePositiveInteger(root.dataset.defaultRangeMinutes, 15),
	maxResults,
	maxLookbackMinutes,
});

createRoot(root).render(
	<StrictMode>
		<TelemetryWorkbench session={session} endpoint={endpoint} maxRangeMinutes={maxLookbackMinutes} />
	</StrictMode>,
);

function parsePositiveInteger(value: string | undefined, fallback: number): number {
	const parsed = value === undefined ? Number.NaN : Number(value);
	return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : fallback;
}
