import { workspaceScenario } from "@belfry/workspace/test-support";
import { expect, type Page, type Route, test } from "@playwright/test";

const { traceId, spanId } = workspaceScenario;
const bounds = { fromNs: "1781419000000000000", toNs: "1781421000000000000", limit: 100 };

test.beforeEach(async ({ page }) => {
	await installApiFixture(page);
});

test("shows how to connect a first Service until telemetry arrives", async ({ page }) => {
	let received = false;
	const empty = { items: [], bounds, truncated: false };
	await page.route(/\/api\/(services|traces\/search)/u, (route) => (received ? respond(route) : json(route, empty)));
	await page.goto("/traces");

	await expect(page.getByRole("heading", { name: "Waiting for your first Service" })).toBeVisible();
	await expect(page.getByText(`OTEL_EXPORTER_OTLP_ENDPOINT=${new URL(page.url()).origin}`)).toBeVisible();
	await expect(page.getByText("belfry skills install")).toBeVisible();
	await expect(page.getByText("belfry doctor")).toBeVisible();

	received = true;
	await expect(page.getByRole("button", { name: "Open trace GET /checkout" })).toBeVisible();
	await expect(page.getByRole("heading", { name: "Waiting for your first Service" })).toBeHidden();
});

test("filters, searches, correlates, restores URLs, and exposes complete detail", async ({ page }) => {
	await page.goto("/traces");
	await expect(page.getByRole("table", { name: "Trace results" })).toBeVisible();
	await expect(page.getByRole("button", { name: "Open trace GET /checkout" })).toBeVisible();

	await page.getByRole("textbox", { name: "Search traces" }).fill("no-match");
	await page.getByRole("button", { name: "Apply trace search" }).click();
	await expect(page.getByRole("heading", { name: "No traces in this time range" })).toBeVisible();
	await page.getByRole("textbox", { name: "Search traces" }).fill("checkout");
	await page.getByRole("button", { name: "Apply trace search" }).click();
	await expect(page).toHaveURL(/q=checkout/u);
	await expect(page.getByText("Text: checkout", { exact: true })).toBeVisible();
	await expect(page.getByRole("button", { name: "Open trace GET /checkout" })).toBeVisible();

	await page.getByRole("button", { name: "Logs" }).click();
	await expect(page.getByRole("button", { name: "payment declined" })).toBeVisible();
	await page.getByRole("button", { name: "Traces" }).click();
	await expect(page.getByRole("button", { name: "Open trace GET /checkout" })).toBeVisible();

	await page.locator('summary[aria-label^="Filter Services"]').click();
	await page.getByRole("checkbox", { name: /checkout/u }).check();
	await expect(page).toHaveURL(/service=/u);
	await page.locator('summary[aria-label^="More filters"]').click();
	await page.getByLabel("Status").selectOption("error");
	await page.getByLabel("Minimum duration (ms)").fill("1.5");
	await page.getByLabel("Trace ID").fill(traceId);
	await page.getByLabel("Attribute key").fill("http.route");
	await page.getByLabel("Attribute operator").selectOption("contains");
	await page.getByLabel("Attribute value").fill("/checkout");
	await page.getByRole("button", { name: "Apply filters" }).click();
	await expect(page).toHaveURL(/status=error/u);
	await expect(page).toHaveURL(/minimumDuration=1500000/u);
	await expect(page).toHaveURL(new RegExp(`filterTrace=${traceId}`, "u"));
	await expect(page.getByText("Status: error", { exact: true })).toBeVisible();
	await expect(page.getByText("Duration ≥ 1.5 ms", { exact: true })).toBeVisible();
	await expect(page.getByText("Attribute: http.route contains /checkout", { exact: true })).toBeVisible();

	await page.locator(".table-row").filter({ hasText: "GET /checkout" }).click();
	await expect(page).toHaveURL(new RegExp(`/traces/${traceId}`, "u"));
	const traceHeading = page.locator(".detail-heading");
	await traceHeading.getByText("Trace context").click();
	await expect(traceHeading.getByText("shop/checkout · test", { exact: true })).toBeVisible();
	await expect(traceHeading.getByText("Complete", { exact: true })).toBeVisible();
	await expect(traceHeading.getByText("2026-06-14T06:53:20.000000001Z", { exact: true })).toBeVisible();
	await expect(page.getByRole("heading", { name: "Span waterfall" })).toBeVisible();
	await expect(page.getByRole("link", { name: "OpenAPI" })).toHaveAttribute("href", "/openapi.json");
	await traceHeading.getByText("Trace context").click();
	await page.getByRole("button", { name: "Zoom in" }).click();
	await expect(page.getByTitle("Reset scale")).toHaveText("2×");
	await page.getByTitle("Reset scale").click();
	await page.getByRole("button", { name: "Collapse GET /checkout" }).click();
	await expect(page.getByRole("button", { name: "Inspect span charge card" })).toBeHidden();
	await page.getByRole("button", { name: "Expand GET /checkout" }).click();
	await expect(page.getByRole("button", { name: "Inspect span charge card" })).toBeVisible();
	await page.getByRole("button", { name: "Inspect span GET /checkout" }).click();
	await expect(page).toHaveURL(new RegExp(`span=${spanId}`, "u"));
	await page.getByRole("button", { name: "Details", exact: true }).click();
	await expect(page.getByText("Dropped span attributes", { exact: true })).toBeVisible();
	await expect(page.getByText("vendor=sampled", { exact: true })).toBeVisible();
	await expect(page.getByRole("tree")).toHaveCount(0);
	await expect(page.getByRole("tab")).toHaveCount(0);
	await expect(page.getByRole("region", { name: "Trace-correlated logs" })).toBeVisible();
	const logRows = page.locator(".trace-log-strip .correlated-log");
	await expect(logRows.first()).toBeVisible();
	expect(await logRows.count()).toBeLessThan(50);

	await page.getByRole("button", { name: "Attributes" }).click();
	await expect(page.getByText("http.method", { exact: true })).toBeVisible();
	await expect(page.getByText("GET", { exact: true })).toBeVisible();
	await page.getByRole("button", { name: "Filter traces by http.method equals GET" }).click();
	await expect(page).toHaveURL(/attribute=/u);
	await expect(page.getByText("Attribute: http.method = GET", { exact: true })).toBeVisible();
	await page.getByRole("button", { name: "Events (1)" }).click();
	await expect(page.getByText("checkout.authorized", { exact: true })).toBeVisible();
	await expect(page.getByText(/dropped attributes 5/u)).toBeVisible();
	await page.getByRole("button", { name: "Links (1)" }).click();
	await expect(page.getByText("Linked span", { exact: true })).toBeVisible();
	await expect(page.getByText(/Trace state linked=true · flags 1 · dropped attributes 7/u)).toBeVisible();

	await page.locator(".trace-log-strip .correlated-log").first().click();
	await expect(page.getByRole("heading", { name: /payment declined/u })).toBeVisible();
	await expect(page.getByText("Complete body", { exact: true })).toBeVisible();
	await expect(page.getByText(/payment declined with complete context/)).toBeVisible();
	await expect(page.getByText("request.user_agent", { exact: true })).toBeVisible();
	await page.getByRole("button", { name: "Details", exact: true }).click();
	await expect(page.getByText("Dropped log attributes", { exact: true })).toBeVisible();

	let releaseCorrelatedLogs = () => {};
	const correlatedLogsPending = new Promise<void>((resolve) => {
		releaseCorrelatedLogs = resolve;
	});
	await page.unroute("**/api/**");
	await page.route("**/api/**", async (route) => {
		if (new URL(route.request().url()).pathname === `/api/traces/${traceId}/logs`) await correlatedLogsPending;
		await respond(route);
	});
	await page.getByRole("button", { name: "Open correlated trace logs" }).click();
	await expect(page).toHaveURL(/\/logs\?/u);
	await expect(page).toHaveURL(new RegExp(`filterTrace=${traceId}`, "u"));
	await expect(page).not.toHaveURL(/service=/u);
	await expect(page.getByRole("status").filter({ hasText: "Loading telemetry…" })).toBeVisible();
	await expect(page.getByRole("heading", { name: "No logs in this time range" })).toHaveCount(0);
	releaseCorrelatedLogs();
	await page.getByRole("button", { name: "payment declined" }).click();
	await expect(page.getByRole("heading", { name: /payment declined/u })).toBeVisible();
	await page.getByRole("button", { name: "Open complete trace and focus span" }).click();
	await expect(page).toHaveURL(new RegExp(`/traces/${traceId}.*span=${spanId}`, "u"));

	let releaseSpanLogs = () => {};
	const spanLogsPending = new Promise<void>((resolve) => {
		releaseSpanLogs = resolve;
	});
	await page.unroute("**/api/**");
	await page.route("**/api/**", async (route) => {
		const url = new URL(route.request().url());
		if (url.pathname === `/api/traces/${traceId}/logs` && url.searchParams.has("spanId")) await spanLogsPending;
		await respond(route);
	});
	await page.getByRole("button", { name: "Open correlated logs for selected span" }).click();
	await expect(page).toHaveURL(new RegExp(`filterSpan=${spanId}`, "u"));
	await expect(page.getByRole("status").filter({ hasText: "Loading telemetry…" })).toBeVisible();
	await expect(page.getByRole("heading", { name: "No logs in this time range" })).toHaveCount(0);
	releaseSpanLogs();
	await page.getByRole("button", { name: "payment declined" }).click();
	await expect(page.getByRole("heading", { name: /payment declined/u })).toBeVisible();

	await page.getByRole("button", { name: "Pause" }).click();
	await expect(page).toHaveURL(/paused=1/u);
	const restorableUrl = page.url();
	await page.reload();
	await expect(page.getByRole("button", { name: "Resume" })).toBeVisible();
	await expect(page.getByRole("heading", { name: /payment declined/u })).toBeVisible();
	await expect(page).toHaveURL(restorableUrl);

	await page.getByRole("button", { name: "Open complete trace and focus span" }).click();
	await expect(page).toHaveURL(new RegExp(`/traces/${traceId}.*span=${spanId}`, "u"));
	await page.goBack();
	await expect(page).toHaveURL(restorableUrl);
	await expect(page.getByRole("heading", { name: /payment declined/u })).toBeVisible();
	await page.goForward();
	await expect(page).toHaveURL(new RegExp(`/traces/${traceId}`, "u"));
});

test("virtualizes large log results while keeping accessible row controls", async ({ page }) => {
	await page.goto("/logs");
	await expect(page.getByRole("table", { name: "Log results" })).toBeVisible();
	await page.locator('summary[aria-label^="More filters"]').click();
	await page.getByLabel("Minimum severity").selectOption("17");
	await page.getByLabel("Span ID").fill(spanId);
	await page.getByRole("button", { name: "Apply filters" }).click();
	await expect(page).toHaveURL(/minimumSeverity=17/u);
	await expect(page).toHaveURL(new RegExp(`filterSpan=${spanId}`, "u"));
	await expect(page.getByText("Severity ≥ 17", { exact: true })).toBeVisible();
	await expect(page.getByRole("table", { name: "Log results" })).toHaveAttribute("aria-rowcount", "150");
	const renderedRows = page.locator(".table-row");
	expect(await renderedRows.count()).toBeLessThan(50);
	await expect(page.getByRole("button", { name: "payment declined" })).toBeVisible();
	const paymentRow = renderedRows.filter({ hasText: "payment declined" });
	await paymentRow.click();
	await expect(page.getByRole("heading", { name: /payment declined/u })).toBeVisible();
});

test("keeps the waterfall and results in place while switching the inspector", async ({ page }) => {
	await page.goto(`/traces/${traceId}?paused=1`);
	const button = (name: string) => page.getByRole("button", { name, exact: true });
	const root = button("Inspect span GET /checkout");
	await expect(root).toHaveAttribute("aria-pressed", "true");
	await expect(page).toHaveURL(new RegExp(`span=${spanId}`));
	await expect(page.getByRole("status").filter({ hasText: "Paused" })).toBeVisible();
	await expect(page.getByRole("table", { name: "Trace results" })).toBeInViewport();
	await expect(button("Attributes")).toHaveAttribute("aria-pressed", "true");
	const before = await root.boundingBox();
	await page.getByRole("region", { name: "Selected-span-correlated logs" }).getByRole("button").first().click();
	const inspector = page.getByRole("complementary", { name: "Inspector" });
	await expect(inspector.getByRole("heading", { name: "Log record" })).toBeInViewport();
	await expect(root).toBeInViewport();
	expect(await root.boundingBox()).toEqual(before);
	await button("Inspect span charge card").click();
	await expect(inspector.getByRole("heading", { name: "charge card" })).toBeVisible();
	await expect(page).not.toHaveURL(/log=/);
	await page.goBack();
	await expect(inspector.getByRole("heading", { name: "Log record" })).toBeVisible();
	await page.keyboard.press("Escape");
	await expect(inspector.getByRole("heading", { name: "GET /checkout" })).toBeVisible();
	await button("Highlight shop/checkout · test").click();
	await expect(button("Highlight shop/checkout · test")).toHaveAttribute("aria-pressed", "true");
	const separator = page.getByRole("separator", { name: "Resize result list" });
	await separator.press("ArrowRight");
	await expect(separator).toHaveAttribute("aria-valuenow", "26");
	await button("Switch to light theme").click();
	await page.reload();
	await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
	await expect(separator).toHaveAttribute("aria-valuenow", "26");
	await button("Switch to dark theme").click();
	await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
	await page.keyboard.press("Escape");
	await expect(page.getByRole("columnheader", { name: /Duration/ })).toBeVisible();
	await page.getByTitle("Toggle errors only").click();
	await expect(page).toHaveURL(/status=error/);
});

test("switches between the trace and inspector on narrow screens", async ({ page }) => {
	await page.setViewportSize({ width: 390, height: 844 });
	await page.goto("/traces?paused=1");
	const button = (name: string) => page.getByRole("button", { name, exact: true });
	await button("Open trace GET /checkout").click();
	await button("Inspect span GET /checkout").click();
	await expect(button("Span details")).toHaveAttribute("aria-pressed", "true");
	await expect(page.getByText("http.method", { exact: true })).toBeVisible();
	await page.locator(".span-logs .correlated-log").first().click();
	await expect(button("Close log")).toBeInViewport();
	await button("Trace").click();
	await expect(button("Inspect span GET /checkout")).toBeInViewport();
	await expect(page).not.toHaveURL(/log=/);
	const overflow = await page.locator(".waterfall-scroll").evaluate((el) => el.scrollWidth - el.clientWidth);
	expect(overflow).toBe(0);
	await button("Close trace detail").click();
	await expect(button("Open trace GET /checkout")).toBeVisible();
});

test("reveals deep-linked spans outside the initial virtual window", async ({ page }) => {
	const child = traceDetail.spans[1];
	if (!child) throw new Error("Missing fixture span");
	const children = Array.from({ length: 180 }, (_, i) => ({
		...child,
		spanId: (i + 1).toString(16).padStart(16, "0"),
		name: `child ${i + 1}`,
	}));
	await page.route(`**/api/traces/${traceId}`, (route) =>
		json(route, { ...traceDetail, spanCount: 181, spans: [traceDetail.spans[0], ...children] }),
	);
	await page.goto(`/traces/${traceId}?paused=1&span=${children.at(-1)?.spanId}`);
	const active = page.getByRole("button", { name: "Inspect span child 180" });
	await expect(active).toBeInViewport();
	await expect(active).toHaveAttribute("aria-pressed", "true");
	expect(await page.locator(".waterfall-row").count()).toBeLessThan(50);
});

test("live inserts leave the results scroll position alone", async ({ page }) => {
	const rows = Array.from({ length: 80 }, (_, i) => ({
		...traceSummary,
		traceId: (i + 1).toString(16).padStart(32, "0"),
		rootOperation: `request ${i}`,
	}));
	let insert = false;
	await page.route("**/api/traces/search", (route) =>
		json(route, {
			...tracePage,
			items: [...(insert ? [{ ...traceSummary, traceId: "a".repeat(32) }] : []), traceSummary, ...rows],
		}),
	);
	await page.goto(`/traces/${traceId}`);
	const results = page.getByRole("table", { name: "Trace results" });
	await expect(results).toHaveAttribute("aria-rowcount", "81");
	const list = page.locator(".results-scroll");
	await list.evaluate((el) => {
		el.scrollTop = 2400;
	});
	await expect(page.getByRole("button", { name: "Open trace request 36", exact: true })).toBeInViewport();
	insert = true;
	await expect(results).toHaveAttribute("aria-rowcount", "82", { timeout: 8000 });
	await expect(list).toHaveJSProperty("scrollTop", 2400);
	await expect(page.getByRole("button", { name: "Inspect span GET /checkout" })).toHaveAttribute(
		"aria-pressed",
		"true",
	);
});

test("keeps the inspector section and distinguishes Services with the same name", async ({ page }) => {
	const [root, child] = traceDetail.spans;
	if (!root || !child) throw new Error("Missing fixture spans");
	const other = { ...child.service, environment: "production" };
	await page.route(`**/api/traces/${traceId}`, (route) =>
		json(route, {
			...traceDetail,
			services: [root.service, other],
			spans: [root, { ...child, service: other, status: { code: 1 } }],
		}),
	);
	await page.goto(`/traces/${traceId}?paused=1`);
	const waterfall = page.locator(".waterfall-scroll");
	await expect(waterfall.getByText("shop/checkout · test")).toBeVisible();
	await expect(waterfall.getByText("shop/checkout · production")).toBeVisible();
	await expect(waterfall.locator(".span-error")).toHaveCount(1);
	await page.getByRole("button", { name: "Events (1)" }).click();
	await page.getByRole("button", { name: "Inspect span charge card" }).click();
	await expect(page.getByRole("button", { name: "Events (0)" })).toHaveAttribute("aria-pressed", "true");
	await expect(page.getByText("No span events.")).toBeVisible();

	const openLog = page.locator(".trace-log-strip .correlated-log").first();
	await openLog.click();
	await expect(page.getByRole("button", { name: "Attributes" })).toHaveAttribute("aria-pressed", "true");
	await page.getByRole("button", { name: "Close log" }).click();
	await expect(page.getByRole("button", { name: "Events (0)" })).toHaveAttribute("aria-pressed", "true");
	await openLog.click();
	await page.getByRole("button", { name: "Inspect span GET /checkout" }).click();
	await expect(page.getByRole("button", { name: "Events (1)" })).toHaveAttribute("aria-pressed", "true");
});

test("counts text-only error logs and honors explicit severity numbers", async ({ page }) => {
	const items = workspaceScenario.makeLogSummaries(3).map((log, i) => ({
		...log,
		severityNumber: i === 2 ? 9 : undefined,
		severityText: i === 1 ? "fatal" : "ERROR",
	}));
	await page.route("**/api/logs/search", (route) => json(route, { ...logPage, items }));
	await page.goto("/logs?paused=1");
	await expect(page.getByText("2 errors", { exact: true })).toBeVisible();
	await expect(page.locator(".results-table .badge.error")).toHaveCount(2);
	await page.getByRole("button", { name: "Filter by severity number ≥ 17" }).click();
	await expect(page).toHaveURL(/minimumSeverity=17/u);
});

test("explains store failures and keeps stale status visible on a narrow trace", async ({ page }) => {
	await page.setViewportSize({ width: 390, height: 844 });
	let failed = true;
	await page.route("**/api/traces/search", (route) =>
		failed
			? route.fulfill({
					status: 503,
					json: {
						_tag: "QueryUnavailable",
						code: "store_unavailable",
						message: "The Telemetry Store cannot complete this query.",
					},
				})
			: json(route, tracePage),
	);
	await page.goto("/traces?paused=1");
	await expect(page.getByRole("alert")).toContainText("The Telemetry Store cannot complete this query.");
	failed = false;
	await page.getByRole("button", { name: "Retry" }).click();
	await page.getByRole("button", { name: "Open trace GET /checkout" }).click();
	await expect(page.getByRole("heading", { name: "Span waterfall" })).toBeVisible();
	failed = true;
	await page.getByRole("button", { name: "Refresh now" }).click();
	await expect(page.getByRole("status").filter({ hasText: /stale/i })).toBeInViewport();
	await expect(page.getByRole("alert")).toContainText("Showing previous results.");
});

test("offers a wider time range when there is no recent telemetry", async ({ page }) => {
	await page.route("**/api/traces/search", async (route) => {
		const { fromNs, toNs } = route.request().postDataJSON();
		return json(
			route,
			BigInt(toNs) - BigInt(fromNs) >= 3_600_000_000_000n ? tracePage : { ...tracePage, items: [] },
		);
	});
	await page.goto("/traces?paused=1");
	await expect(page.getByRole("button", { name: "Clear filters" })).toHaveCount(0);
	await page.getByRole("button", { name: "Show last hour" }).click();
	await expect(page.getByRole("button", { name: "Open trace GET /checkout" })).toBeVisible();
	await expect(page.getByRole("combobox", { name: "Time range" })).toHaveValue("60");
});

test("keeps the trace usable when a correlated log can no longer be loaded", async ({ page }) => {
	await page.route("**/api/logs/*", (route) =>
		route.fulfill({ status: 404, json: { code: "not_found", message: "Log expired" } }),
	);
	await page.goto(`/traces/${traceId}?paused=1`);
	await page.locator(".trace-log-strip .correlated-log").first().click();
	await expect(page.getByRole("alert")).toBeVisible();
	await page.getByRole("button", { name: "Close log" }).click();
	await expect(page.getByRole("heading", { name: "Span details" })).toBeVisible();
	await expect(page.getByRole("button", { name: "Inspect span GET /checkout" })).toHaveAttribute(
		"aria-pressed",
		"true",
	);
});

const installApiFixture = async (page: Page): Promise<void> => {
	await page.route("**/api/**", async (route) => respond(route));
};

const respond = async (route: Route): Promise<void> => {
	const request = route.request();
	const path = new URL(request.url()).pathname;
	if (path === "/api/services") return json(route, servicePage);
	if (path === "/api/traces/search") {
		const payload = request.postDataJSON() as { readonly text?: string };
		return json(route, payload.text === "no-match" ? { ...tracePage, items: [] } : tracePage);
	}
	if (path === `/api/traces/${traceId}`) return json(route, traceDetail);
	if (path === `/api/traces/${traceId}/logs`) {
		const cursor = new URL(request.url()).searchParams.get("cursor");
		return cursor === null
			? json(route, {
					items: correlatedLogs.slice(0, 100),
					bounds,
					truncated: true,
					nextCursor: "correlated-page-2",
				})
			: json(route, {
					items: correlatedLogs.slice(100),
					bounds,
					truncated: false,
				});
	}
	if (path === "/api/logs/search") return json(route, logPage);
	if (path.startsWith("/api/logs/")) return json(route, logDetail);
	if (path === "/api/health")
		return json(route, {
			status: "ok",
			live: true,
			migrationReady: true,
			writerReady: true,
			readsAvailable: true,
			queueDepth: 0,
			queueBytes: "0",
			databaseSizeBytes: "4096",
			storageSizeBytes: "4096",
			walSizeBytes: "0",
		});
	await route.fulfill({
		status: 404,
		contentType: "application/json",
		body: JSON.stringify({ code: "not_found", message: `No fixture for ${path}` }),
	});
};

const json = (route: Route, value: unknown): Promise<void> =>
	route.fulfill({
		status: 200,
		contentType: "application/json",
		body: JSON.stringify(value, (_key, item) => (typeof item === "bigint" ? item.toString() : item)),
	});

const servicePage = {
	items: [workspaceScenario.serviceSummary],
	bounds,
	truncated: false,
};
const traceSummary = workspaceScenario.traceSummary;
const tracePage = { items: [traceSummary], bounds, truncated: false };
const logPage = {
	items: workspaceScenario.makeLogSummaries(150),
	bounds: { ...bounds, limit: 200 },
	truncated: false,
};
const correlatedLogs = workspaceScenario.makeLogSummaries(150);
const traceDetail = {
	...workspaceScenario.traceDetail,
	spans: workspaceScenario.traceDetail.spans.map((span) => ({ ...span, logCount: 150 })),
	logs: correlatedLogs,
};
const logDetail = workspaceScenario.logDetail;
