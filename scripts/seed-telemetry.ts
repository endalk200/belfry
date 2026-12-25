/**
 * Fills a running Belfry Daemon with realistic traces and logs for UI work.
 *
 *   bun run seed               backfill the last 24 hours
 *   bun run seed --days 3      backfill further back
 *   bun run seed --live        backfill, then keep sending until interrupted
 *
 * It only ever adds telemetry through the public OTLP endpoints. Every minute of the clock always produces the same
 * traces with the same IDs, so a later run skips whatever the Store already holds instead of duplicating it.
 */
import { parseArgs } from "node:util";

type Scalar = string | number | boolean;
type AttributeValue =
	Scalar | Uint8Array | null | ReadonlyArray<AttributeValue> | { readonly [key: string]: AttributeValue };
type Attributes = Readonly<Record<string, AttributeValue>>;

type Service = {
	/** Undefined omits `service.name`, which Belfry reports as an unknown Service. */
	readonly name: string | undefined;
	readonly namespace?: string;
	readonly environment?: string;
	readonly scope: string;
	readonly resource?: Attributes;
	readonly droppedAttributes?: number;
};

type SpanEvent = { readonly name: string; readonly atUs: number; readonly attributes: Attributes };
type SpanLink = { readonly traceId: string; readonly spanId: string; readonly attributes: Attributes };

type Span = {
	readonly service: Service;
	readonly spanId: string;
	parentSpanId: string | undefined;
	readonly name: string;
	readonly kind: number;
	startUs: number;
	/** Undefined leaves the span running. */
	endUs: number | undefined;
	status: { code: 0 | 1 | 2; message?: string };
	readonly attributes: Record<string, AttributeValue>;
	readonly events: Array<SpanEvent>;
	readonly links: Array<SpanLink>;
	traceState?: string;
	dropped?: { readonly attributes: number; readonly events: number; readonly links: number };
};

type Severity = keyof typeof severityNumbers;

type Log = {
	readonly service: Service;
	readonly atUs: number;
	readonly severity: Severity | undefined;
	readonly body: AttributeValue;
	readonly attributes: Attributes;
	readonly traceId: string | undefined;
	readonly spanId: string | undefined;
	readonly eventName?: string;
	readonly droppedAttributes?: number;
};

type LogOptions = { readonly service?: Service; readonly eventName?: string; readonly droppedAttributes?: number };
type SpanOptions = { readonly kind?: number; readonly attributes?: Attributes; readonly parentSpanId?: string };

const severityNumbers = { TRACE: 1, DEBUG: 5, INFO: 9, WARN: 13, ERROR: 17, FATAL: 21 } as const;
const Kind = { internal: 1, server: 2, client: 3, producer: 4, consumer: 5 } as const;

const minuteUs = 60_000_000;
/** The longest generated trace runs for less than this, so older minutes can never still be finishing. */
const longestTraceMinutes = 45;
/** Recent minutes are busier so the default 15-minute Workspace range has plenty to show. */
const busyMinutes = 60;
/** A day takes roughly 200 MB, and Belfry starts deleting the oldest telemetry at 1 GiB by default. */
const maximumDays = 4;
const batchRecords = 2_000;
/** The lowest value Belfry accepts for `query.max_results`, so every valid configuration allows it. */
const queryPageSize = 100;

// ---------------------------------------------------------------------------------------------------------------------
// Services

const shopService = (name: string, scope: string, language: string, version: string): Service => ({
	name,
	namespace: "demo-shop",
	environment: "development",
	scope,
	resource: {
		"service.version": version,
		"service.instance.id": `${name}-1`,
		"telemetry.sdk.language": language,
		"telemetry.sdk.name": "opentelemetry",
		"host.name": "dev-machine.local",
		"process.pid": 4_000 + name.length * 37,
	},
});

const web = shopService("storefront-web", "@opentelemetry/instrumentation-fetch", "webjs", "3.18.0");
const gateway = shopService("api-gateway", "@opentelemetry/instrumentation-http", "nodejs", "2.4.1");
const catalog = shopService("catalog-api", "io.opentelemetry.spring-webmvc-6.0", "java", "1.31.0");
const checkout = shopService("checkout-api", "go.opentelemetry.io/contrib/net/http/otelhttp", "go", "5.2.0");
const payments = shopService("payments-api", "opentelemetry.instrumentation.fastapi", "python", "0.9.7");
const inventory = shopService("inventory-api", "opentelemetry-instrumentation-axum", "rust", "1.7.3");
const orders = shopService("order-worker", "@opentelemetry/instrumentation-kafkajs", "nodejs", "2.4.1");
const notifications = shopService("notification-worker", "@opentelemetry/instrumentation-kafkajs", "nodejs", "1.1.0");
const stagingCheckout: Service = { ...checkout, environment: "staging" };
const bareScript: Service = { name: "one-off-script", scope: "" };
const unknownService: Service = { name: undefined, scope: "manual" };

const services = [
	web,
	gateway,
	catalog,
	checkout,
	payments,
	inventory,
	orders,
	notifications,
	stagingCheckout,
	bareScript,
];

// ---------------------------------------------------------------------------------------------------------------------
// Recording

type Random = () => number;

const seededRandom = (key: string): Random => {
	let state = Number(BigInt(Bun.hash(key)) & 0xffff_ffffn);
	return () => {
		state = (state + 0x6d2b79f5) | 0;
		let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
		mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
		return ((mixed ^ (mixed >>> 14)) >>> 0) / 4_294_967_296;
	};
};

const hexadecimalHash = (key: string): string => Bun.hash(key).toString(16).padStart(16, "0");

/** Records one trace against a simulated clock: a span lasts for as long as the work inside its body takes. */
class Recorder {
	readonly traceId: string;
	readonly spans: Array<Span> = [];
	readonly logs: Array<Log> = [];
	clockUs: number;
	#stack: Array<Span> = [];

	constructor(
		readonly key: string,
		startUs: number,
		readonly random: Random,
	) {
		this.traceId = hexadecimalHash(`${key}:high`) + hexadecimalHash(`${key}:low`);
		this.clockUs = startUs;
	}

	/** Advance by roughly `milliseconds`, with the long tail that real latencies have. */
	wait(milliseconds: number): void {
		const gaussian = this.random() + this.random() + this.random() - 1.5;
		this.clockUs += milliseconds * 1_000 * Math.exp(gaussian * 0.9);
	}

	chance(probability: number): boolean {
		return this.random() < probability;
	}

	integer(minimum: number, maximum: number): number {
		return minimum + Math.floor(this.random() * (maximum - minimum + 1));
	}

	pick<A>(values: ReadonlyArray<A>): A {
		return values[Math.floor(this.random() * values.length)] as A;
	}

	span(service: Service, name: string, options: SpanOptions = {}, body: (span: Span) => void = () => {}): Span {
		const span: Span = {
			service,
			spanId: hexadecimalHash(`${this.traceId}:${this.spans.length}`),
			parentSpanId: options.parentSpanId ?? this.#stack.at(-1)?.spanId,
			name,
			kind: options.kind ?? Kind.internal,
			startUs: this.clockUs,
			endUs: undefined,
			status: { code: 0 },
			attributes: { ...options.attributes },
			events: [],
			links: [],
		};
		this.spans.push(span);
		this.#stack.push(span);
		body(span);
		this.#stack.pop();
		span.endUs = this.clockUs;
		return span;
	}

	parallel(tasks: ReadonlyArray<() => void>): void {
		const startUs = this.clockUs;
		let endUs = startUs;
		for (const task of tasks) {
			this.clockUs = startUs + this.random() * 400;
			task();
			endUs = Math.max(endUs, this.clockUs);
		}
		this.clockUs = endUs;
	}

	/** Run work that starts after a delay without holding the current span open, as a queue consumer does. */
	later(milliseconds: number, task: () => void): void {
		const resumeUs = this.clockUs;
		this.wait(milliseconds);
		task();
		this.clockUs = resumeUs;
	}

	log(severity: Severity | undefined, body: AttributeValue, attributes: Attributes = {}, options: LogOptions = {}) {
		const span = this.#stack.at(-1);
		const service = options.service ?? span?.service;
		if (service === undefined) throw new Error("A log outside any span needs an explicit Service.");
		this.logs.push({
			service,
			atUs: this.clockUs,
			severity,
			body,
			attributes,
			traceId: span === undefined ? undefined : this.traceId,
			spanId: span?.spanId,
			...(options.eventName === undefined ? {} : { eventName: options.eventName }),
			...(options.droppedAttributes === undefined ? {} : { droppedAttributes: options.droppedAttributes }),
		});
	}

	fail(span: Span, message: string, exception?: { readonly type: string; readonly stack: string }): void {
		span.status = { code: 2, message };
		if (exception === undefined) return;
		span.attributes["error.type"] = exception.type;
		span.events.push({
			name: "exception",
			atUs: this.clockUs,
			attributes: {
				"exception.type": exception.type,
				"exception.message": message,
				"exception.stacktrace": exception.stack,
			},
		});
	}

	/** When everything recorded here has happened, and so when an exporter could have delivered it. */
	get completeUs(): number {
		return Math.max(
			...this.spans.map((span) => span.endUs ?? span.startUs),
			...this.logs.map((log) => log.atUs),
			this.clockUs,
		);
	}
}

// ---------------------------------------------------------------------------------------------------------------------
// Everyday traffic

type Incident = "payment-outage" | "slow-database" | undefined;

const incidentAt = (minute: number): Incident => {
	const hour = Math.floor(minute / 60);
	const minuteOfHour = minute % 60;
	if (hour % 3 === 0 && minuteOfHour >= 12 && minuteOfHour < 22) return "payment-outage";
	if (hour % 3 === 1 && minuteOfHour >= 35 && minuteOfHour < 47) return "slow-database";
	return undefined;
};

const products = ["trail-shoe", "rain-shell", "wool-sock", "day-pack", "head-lamp", "camp-stove", "water-filter"];
const userAgents = ["Chrome/143.0 macOS", "Safari/26.1 iOS", "Firefox/146.0 Linux", "Edge/143.0 Windows"];

const httpAttributes = (method: string, route: string, status: number): Attributes => ({
	"http.request.method": method,
	"http.route": route,
	"http.response.status_code": status,
});

const userRequest = (
	trace: Recorder,
	page: string,
	method: string,
	route: string,
	body: (server: Span) => number,
): void => {
	const user = `user-${trace.integer(1, 180)}`;
	trace.span(web, page, { attributes: { "user.id": user, "browser.user_agent": trace.pick(userAgents) } }, (root) => {
		trace.wait(4);
		trace.span(web, `HTTP ${method}`, { kind: Kind.client, attributes: { "url.path": route } }, (client) => {
			trace.wait(9);
			trace.span(gateway, `${method} ${route}`, { kind: Kind.server }, (server) => {
				trace.span(gateway, "authenticate session", { attributes: { "user.id": user } }, () => trace.wait(1.5));
				const status = body(server);
				Object.assign(server.attributes, httpAttributes(method, route, status));
				client.attributes["http.response.status_code"] = status;
				if (status >= 500) {
					trace.fail(server, `HTTP ${status}`);
					trace.fail(client, `HTTP ${status}`);
					trace.fail(root, "request failed");
				}
				trace.log(
					status >= 500 ? "ERROR" : status >= 400 ? "WARN" : "INFO",
					`${method} ${route} ${status}`,
					httpAttributes(method, route, status),
				);
			});
			trace.wait(7);
		});
		trace.span(web, "render", {}, () => trace.wait(14));
	});
};

const databaseQuery = (
	trace: Recorder,
	service: Service,
	statement: string,
	milliseconds: number,
	incident: Incident,
): void => {
	const [operation = "SELECT"] = statement.split(" ");
	const table = statement.match(/(?:FROM|INTO|UPDATE) (\w+)/u)?.[1] ?? "unknown";
	trace.span(
		service,
		`${operation} ${table}`,
		{
			kind: Kind.client,
			attributes: {
				"db.system.name": "postgresql",
				"db.namespace": "shop",
				"db.collection.name": table,
				"db.query.text": statement,
			},
		},
		() => {
			const slow = incident === "slow-database";
			trace.wait(slow ? milliseconds * 90 + 400 : milliseconds);
			if (slow) {
				trace.log("WARN", `slow query on ${table}: sequential scan`, {
					"db.collection.name": table,
					"db.rows_examined": trace.integer(200_000, 2_000_000),
				});
			}
		},
	);
};

const browseProducts = (trace: Recorder, incident: Incident): void =>
	userRequest(trace, "page /products", "GET", "/api/products", () => {
		trace.span(catalog, "GET /products", { kind: Kind.server, attributes: { "page.size": 24 } }, () => {
			const hit = trace.chance(0.6);
			trace.span(
				catalog,
				"GET products:list",
				{ kind: Kind.client, attributes: { "db.system.name": "redis", "cache.hit": hit } },
				() => trace.wait(0.6),
			);
			trace.log("DEBUG", hit ? "product list served from cache" : "product list cache miss", {
				"cache.hit": hit,
			});
			if (!hit) databaseQuery(trace, catalog, "SELECT id, name, price FROM products LIMIT 24", 8, incident);
			trace.wait(2);
		});
		return 200;
	});

const viewProduct = (trace: Recorder, incident: Incident): void => {
	const sku = trace.pick(products);
	userRequest(trace, "page /products/:sku", "GET", "/api/products/:sku", () => {
		const missing = trace.chance(0.06);
		trace.parallel([
			() =>
				trace.span(
					catalog,
					"GET /products/{sku}",
					{ kind: Kind.server, attributes: { "product.sku": sku } },
					() => {
						databaseQuery(trace, catalog, "SELECT * FROM products WHERE sku = $1", 4, incident);
						if (missing) trace.log("WARN", `product ${sku} is not published`, { "product.sku": sku });
					},
				),
			() =>
				trace.span(
					inventory,
					"GET /stock/{sku}",
					{ kind: Kind.server, attributes: { "product.sku": sku } },
					() => databaseQuery(trace, inventory, "SELECT available FROM stock WHERE sku = $1", 3, incident),
				),
			() =>
				trace.span(catalog, "GET /products/{sku}/reviews", { kind: Kind.server }, () =>
					databaseQuery(trace, catalog, "SELECT * FROM reviews WHERE sku = $1", 11, incident),
				),
		]);
		return missing ? 404 : 200;
	});
};

const searchProducts = (trace: Recorder): void => {
	const query = trace.pick(["waterproof jacket", "running", "gift under 50", "tält", "登山靴"]);
	userRequest(trace, "page /search", "GET", "/api/search", () => {
		trace.span(catalog, "GET /search", { kind: Kind.server, attributes: { "search.query": query } }, (span) => {
			trace.span(
				catalog,
				"search products",
				{ kind: Kind.client, attributes: { "db.system.name": "elasticsearch" } },
				() => trace.wait(35),
			);
			const results = trace.integer(0, 60);
			span.attributes["search.results"] = results;
			span.status = { code: 1 };
			trace.log("INFO", { message: "search completed", query, results }, { "search.results": results });
		});
		return 200;
	});
};

const paymentTimeoutStack = `httpx.ReadTimeout: The read operation timed out
  File "/app/payments/routes/charges.py", line 88, in create_charge
    response = await provider.charge(order_id, amount, currency)
  File "/app/payments/provider.py", line 41, in charge
    return await self._client.post("/v1/charges", json=payload)
  File "/usr/lib/python3.13/site-packages/httpx/_client.py", line 1859, in post
    return await self.request("POST", url, json=json)`;

const chargeCard = (trace: Recorder, orderId: string, incident: Incident): boolean => {
	let charged = false;
	trace.span(payments, "POST /charges", { kind: Kind.server, attributes: { "order.id": orderId } }, (server) => {
		const amount = trace.integer(900, 32_000) / 100;
		server.attributes["payment.amount"] = amount;
		server.attributes["payment.currency"] = trace.pick(["EUR", "USD", "GBP"]);
		for (let attempt = 1; attempt <= 3 && !charged; attempt += 1) {
			trace.span(
				payments,
				"POST api.cardprovider.example",
				{
					kind: Kind.client,
					attributes: {
						"server.address": "api.cardprovider.example",
						"http.request.resend_count": attempt - 1,
					},
				},
				(client) => {
					if (incident === "payment-outage" && trace.chance(0.8)) {
						trace.wait(2_000);
						trace.fail(client, "The read operation timed out", {
							type: "httpx.ReadTimeout",
							stack: paymentTimeoutStack,
						});
						trace.log("WARN", `payment attempt ${attempt} of 3 timed out`, {
							"order.id": orderId,
							"payment.attempt": attempt,
						});
						return;
					}
					trace.wait(180);
					client.attributes["http.response.status_code"] = 201;
					charged = true;
				},
			);
			if (!charged) trace.wait(120 * attempt);
		}
		if (charged) {
			trace.log("INFO", "payment authorized", { "order.id": orderId, "payment.amount": amount });
			return;
		}
		trace.fail(server, "payment provider unavailable");
		trace.log(
			"ERROR",
			`Payment failed for ${orderId} after 3 attempts\n${paymentTimeoutStack}`,
			{ "order.id": orderId, "exception.type": "httpx.ReadTimeout" },
			{ eventName: "payment.failed" },
		);
	});
	return charged;
};

const fulfilOrder = (trace: Recorder, orderId: string, incident: Incident): void => {
	const messaging = (operation: string, topic: string): Attributes => ({
		"messaging.system": "kafka",
		"messaging.operation.type": operation,
		"messaging.destination.name": topic,
	});
	trace.span(
		checkout,
		"send orders.placed",
		{
			kind: Kind.producer,
			attributes: messaging("send", "orders.placed"),
		},
		() => {
			trace.wait(3);
			trace.later(60, () =>
				trace.span(
					orders,
					"process orders.placed",
					{
						kind: Kind.consumer,
						attributes: { ...messaging("process", "orders.placed"), "order.id": orderId },
					},
					() => {
						databaseQuery(trace, orders, "INSERT INTO shipments (order_id) VALUES ($1)", 6, incident);
						trace.log(
							"INFO",
							{ message: "shipment created", orderId, warehouse: "north-1" },
							{ "order.id": orderId },
						);
						trace.span(
							notifications,
							"send order confirmation",
							{
								kind: Kind.consumer,
								attributes: messaging("process", "emails.outbound"),
							},
							(email) => {
								trace.wait(90);
								if (!trace.chance(0.05)) return;
								trace.fail(email, "mailbox unavailable");
								trace.log("ERROR", "could not deliver order confirmation", { "smtp.code": 550 });
							},
						);
					},
				),
			);
		},
	);
};

const placeOrder = (trace: Recorder, incident: Incident): void =>
	userRequest(trace, "submit checkout", "POST", "/api/checkout", () => {
		const orderId = `order-${trace.integer(1_000, 1_600)}`;
		const items = trace.integer(1, 5);
		let status = 201;
		trace.span(
			checkout,
			"POST /checkout",
			{ kind: Kind.server, attributes: { "order.id": orderId, "cart.items": items } },
			(server) => {
				databaseQuery(trace, checkout, "SELECT * FROM carts WHERE user_id = $1", 3, incident);
				trace.span(inventory, "POST /reservations", { kind: Kind.server }, (reservation) => {
					trace.parallel(
						Array.from({ length: items }, () => () => {
							databaseQuery(trace, inventory, "UPDATE stock SET available = available - 1", 5, incident);
						}),
					);
					if (!trace.chance(0.07)) return;
					status = 409;
					reservation.attributes["inventory.available"] = false;
					trace.log("WARN", "not enough stock to reserve the order", { "order.id": orderId });
				});
				if (status !== 409 && !chargeCard(trace, orderId, incident)) status = 502;
				if (status === 502) {
					trace.fail(server, "checkout failed: payment provider unavailable");
					trace.log("ERROR", "checkout failed", { "order.id": orderId, retryable: true });
				}
				if (status !== 201) return;
				databaseQuery(trace, checkout, "INSERT INTO orders (id, total) VALUES ($1, $2)", 7, incident);
				server.events.push({ name: "order.placed", atUs: trace.clockUs, attributes: { "order.id": orderId } });
				server.status = { code: 1 };
				trace.log("INFO", `order ${orderId} placed`, { "order.id": orderId, "cart.items": items });
				fulfilOrder(trace, orderId, incident);
			},
		);
		return status;
	});

const healthCheck = (trace: Recorder): void => {
	const service = trace.pick([catalog, checkout, payments, inventory]);
	trace.span(service, "GET /healthz", { kind: Kind.server, attributes: httpAttributes("GET", "/healthz", 200) }, () =>
		trace.wait(0.4),
	);
};

const syncInventory = (trace: Recorder, incident: Incident): void => {
	trace.span(inventory, "cron inventory-sync", { attributes: { "job.schedule": "*/15 * * * *" } }, () => {
		trace.log("INFO", "inventory sync started");
		for (let page = 1; page <= 6; page += 1) {
			trace.span(inventory, `sync page ${page}`, { attributes: { "job.page": page } }, () => {
				trace.wait(140);
				databaseQuery(trace, inventory, "UPDATE stock SET available = $1", 20, incident);
			});
		}
		trace.log("INFO", "inventory sync finished", { "job.pages": 6 });
	});
};

const everydayTrace = (trace: Recorder, incident: Incident): void => {
	const roll = trace.random();
	if (roll < 0.25) browseProducts(trace, incident);
	else if (roll < 0.47) viewProduct(trace, incident);
	else if (roll < 0.6) searchProducts(trace);
	else if (roll < 0.84) placeOrder(trace, incident);
	else if (roll < 0.95) healthCheck(trace);
	else syncInventory(trace, incident);
};

// ---------------------------------------------------------------------------------------------------------------------
// Awkward cases: one every three minutes of the last hour, in rotation, so the default range holds several of them

const awkwardCases: ReadonlyArray<(trace: Recorder) => void> = [
	function hugeTrace(trace) {
		trace.span(catalog, "reindex catalog (650 spans)", {}, () => {
			for (let batch = 0; batch < 25; batch += 1) {
				trace.span(catalog, `index batch ${batch + 1}`, { attributes: { "job.batch": batch + 1 } }, () =>
					trace.parallel(
						Array.from({ length: 25 }, (_, item) => () => {
							trace.span(catalog, `index product ${item + 1}`, {}, (span) => {
								trace.wait(30);
								if (batch === 14 && item === 9) trace.fail(span, "document rejected by mapping");
							});
						}),
					),
				);
			}
		});
	},
	function deepNesting(trace) {
		const descend = (level: number): void => {
			trace.span(level % 2 === 0 ? catalog : gateway, `resolve category level ${level}`, {}, () => {
				trace.wait(2);
				if (level < 40) descend(level + 1);
				trace.wait(1);
			});
		};
		descend(1);
	},
	function microscopicSpans(trace) {
		trace.span(inventory, "hash lookup (microseconds)", {}, () => {
			for (let index = 0; index < 5; index += 1)
				trace.span(inventory, "probe bucket", {}, () => trace.wait(0.002));
		});
	},
	function longRunningJob(trace) {
		trace.span(orders, "nightly reconciliation (long job)", {}, () => {
			trace.log("INFO", "reconciliation started");
			for (const ledger of ["orders", "refunds", "payouts"]) {
				trace.span(orders, `reconcile ${ledger}`, {}, () => {
					trace.clockUs += trace.integer(5, 12) * minuteUs;
				});
			}
			trace.span(orders, "write report", {}, () => trace.wait(12));
			trace.log("INFO", "reconciliation finished");
		});
	},
	function neverFinished(trace) {
		const root = trace.span(orders, "process orders.refunded (still running)", { kind: Kind.consumer }, () => {
			databaseQuery(trace, orders, "SELECT * FROM refunds FOR UPDATE", 9, undefined);
			trace.log("INFO", "waiting for refund approval");
			trace.span(orders, "await approval", {}, () => trace.wait(5));
		});
		root.endUs = undefined;
		for (const span of trace.spans) if (span.name === "await approval") span.endUs = undefined;
	},
	function missingParent(trace) {
		trace.span(
			payments,
			"POST /refunds (parent never exported)",
			{ kind: Kind.server, parentSpanId: hexadecimalHash(`${trace.key}:absent`) },
			() => databaseQuery(trace, payments, "INSERT INTO refunds (id) VALUES ($1)", 8, undefined),
		);
	},
	function multipleRoots(trace) {
		for (const name of ["import suppliers", "import prices", "import images"]) {
			trace.span(catalog, name, {}, () => trace.wait(160));
			trace.wait(40);
		}
	},
	function parentCycle(trace) {
		const first = trace.span(checkout, "cycle A", {}, () => trace.wait(20));
		const second = trace.span(checkout, "cycle B", {}, () => trace.wait(20));
		first.parentSpanId = second.spanId;
		second.parentSpanId = first.spanId;
	},
	function clockSkew(trace) {
		trace.span(gateway, "GET /api/quote (clock skew)", { kind: Kind.server }, () => {
			trace.wait(30);
			const skewed = trace.span(payments, "GET /quote", { kind: Kind.server }, () => trace.wait(60));
			skewed.startUs -= 75_000;
			skewed.endUs = (skewed.endUs ?? trace.clockUs) - 75_000;
			trace.wait(20);
		});
	},
	function unidentifiedServices(trace) {
		trace.span(bareScript, "migrate legacy orders", {}, () => {
			trace.wait(20);
			trace.span(unknownService, "call without service.name", { kind: Kind.client }, () => {
				trace.wait(40);
				trace.log("WARN", "this process never set OTEL_SERVICE_NAME");
			});
			trace.span(stagingCheckout, "POST /orders/import", { kind: Kind.server }, () => trace.wait(35));
		});
	},
	function longAndMissingText(trace) {
		const name =
			"POST /api/v2/organizations/{organizationId}/storefronts/{storefrontId}/checkout-sessions/{sessionId}/line-items/{lineItemId}/adjustments:recalculate";
		trace.span(gateway, name, { kind: Kind.server }, () => {
			trace.wait(12);
			trace.span(checkout, "", {}, () => trace.wait(9));
			trace.span(checkout, "再計算 · Überprüfung · 🧾 <b>not markup</b>", {}, () => trace.wait(15));
			trace.log("INFO", "");
			trace.log("INFO", `unbroken-token-${"a1b2c3d4".repeat(60)}`);
			trace.log("INFO", "line one\n\tindented line two\n\n    line four after a blank line");
		});
	},
	function everyValueType(trace) {
		trace.span(checkout, "price cart (every value type)", { attributes: valueTypes }, (span) => {
			for (let index = 1; index <= 40; index += 1) {
				span.attributes[`feature.flag_${String(index).padStart(2, "0")}`] = index % 3 === 0;
			}
			span.traceState = "vendor=sampled,congo=t61rcWkgMzE";
			span.dropped = { attributes: 12, events: 3, links: 1 };
			for (let index = 1; index <= 4; index += 1) {
				trace.wait(10);
				span.events.push({ name: `discount.rule_${index}`, atUs: trace.clockUs, attributes: valueTypes });
				span.links.push({
					traceId: hexadecimalHash(`${trace.key}:link:${index}`).repeat(2),
					spanId: hexadecimalHash(`${trace.key}:link-span:${index}`),
					attributes: { "link.reason": index % 2 === 0 ? "retry" : "batch" },
				});
			}
			trace.log(
				"INFO",
				{
					message: "cart priced",
					cart: {
						lines: Array.from({ length: 60 }, (_, index) => ({
							sku: products[index % products.length] ?? "",
							quantity: (index % 4) + 1,
							price: { amount: 1_999 + index * 25, currency: "EUR", taxable: index % 5 !== 0 },
						})),
					},
				},
				valueTypes,
				{ eventName: "cart.priced", droppedAttributes: 7 },
			);
		});
	},
	function cascadingFailure(trace) {
		const stack = `java.lang.IllegalStateException: Connection pool exhausted
${Array.from({ length: 45 }, (_, index) => `\tat com.demoshop.catalog.layer${index}.Handler.invoke(Handler.java:${100 + index * 7})`).join("\n")}
Caused by: java.sql.SQLTransientConnectionException: request timed out after 30000ms`;
		trace.span(gateway, "GET /api/recommendations", { kind: Kind.server }, (root) => {
			trace.span(catalog, "GET /recommendations", { kind: Kind.server }, (server) => {
				trace.span(catalog, "acquire connection", {}, (span) => {
					trace.clockUs += 30_000_000;
					trace.fail(span, "Connection pool exhausted", { type: "java.lang.IllegalStateException", stack });
					trace.log("FATAL", stack, { "exception.type": "java.lang.IllegalStateException" });
				});
				trace.fail(server, "Connection pool exhausted");
			});
			trace.fail(root, "HTTP 503");
		});
	},
	function logStorm(trace) {
		trace.span(notifications, "send newsletter (400 logs)", { kind: Kind.consumer }, () => {
			for (let index = 1; index <= 400; index += 1) {
				trace.wait(6);
				if (index % 50 === 0) trace.log("WARN", `rate limited after ${index} recipients, backing off`);
				else trace.log("DEBUG", `queued newsletter for recipient ${index}`, { "newsletter.batch": index % 8 });
			}
		});
	},
	function uncorrelatedLogs(trace) {
		for (const severity of Object.keys(severityNumbers) as Array<Severity>) {
			trace.wait(300);
			trace.log(severity, `${severity.toLowerCase()} message outside any trace`, {}, { service: inventory });
		}
		trace.log(undefined, "message without a severity", {}, { service: inventory });
		// Every recording with logs needs a correlated one, or a later run cannot tell that they were delivered.
		trace.span(inventory, "reload configuration", {}, () => {
			trace.wait(8);
			trace.log("INFO", "configuration reloaded");
		});
	},
];

const valueTypes: Attributes = {
	"sample.string": "plain text",
	"sample.integer": 9_007_199_254_740_991,
	"sample.double": 0.125,
	"sample.boolean": true,
	"sample.bytes": new Uint8Array([0xbe, 0x1f, 0x42]),
	"sample.array": ["warehouse-a", 7, false],
	"sample.map": { region: "eu-north", capacity: { used: 12, total: 40 } },
	"sample.empty": null,
};

// ---------------------------------------------------------------------------------------------------------------------
// Schedule

const tracesPerMinute = (minute: number, random: Random, busy: boolean): number => {
	if (busy) return 14;
	const hour = new Date(minute * 60_000).getHours();
	const daylight = Math.max(0, Math.sin(((hour - 6) / 16) * Math.PI));
	return Math.floor(0.6 + daylight * 3 + random());
};

const recordMinute = (minute: number, busy: boolean): ReadonlyArray<Recorder> => {
	const recorders: Array<Recorder> = [];
	const record = (slot: string, scenario: (trace: Recorder) => void) => {
		const key = `belfry-demo:${minute}:${slot}`;
		const random = seededRandom(key);
		const trace = new Recorder(key, (minute + random()) * minuteUs, random);
		scenario(trace);
		recorders.push(trace);
	};
	const incident = incidentAt(minute);
	const count = tracesPerMinute(minute, seededRandom(`belfry-demo:${minute}`), busy);
	for (let slot = 0; slot < count; slot += 1) record(String(slot), (trace) => everydayTrace(trace, incident));
	// Several cases are large, so older history repeats them less often to stay well inside the Store's size limit.
	const awkwardCase = minute % (busy ? 3 : 21) === 0 ? awkwardCases[(minute / 3) % awkwardCases.length] : undefined;
	if (awkwardCase !== undefined) record("awkward", awkwardCase);
	return recorders;
};

// ---------------------------------------------------------------------------------------------------------------------
// OTLP/JSON

const nanoseconds = (microseconds: number): string => {
	const whole = Math.floor(microseconds);
	return (BigInt(whole) * 1_000n + BigInt(Math.floor((microseconds - whole) * 1_000))).toString();
};

const otlpValue = (value: AttributeValue): Record<string, unknown> => {
	if (value === null) return {};
	if (typeof value === "string") return { stringValue: value };
	if (typeof value === "boolean") return { boolValue: value };
	if (typeof value === "number")
		return Number.isInteger(value) ? { intValue: String(value) } : { doubleValue: value };
	if (value instanceof Uint8Array) return { bytesValue: Buffer.from(value).toString("base64") };
	if (Array.isArray(value)) return { arrayValue: { values: value.map(otlpValue) } };
	return { kvlistValue: { values: otlpAttributes(value as Attributes) } };
};

const otlpAttributes = (attributes: Attributes) =>
	Object.entries(attributes).map(([key, value]) => ({ key, value: otlpValue(value) }));

const otlpResource = (service: Service) => ({
	attributes: otlpAttributes({
		...(service.name === undefined ? {} : { "service.name": service.name }),
		...(service.namespace === undefined ? {} : { "service.namespace": service.namespace }),
		...(service.environment === undefined ? {} : { "deployment.environment.name": service.environment }),
		...service.resource,
	}),
});

const otlpSpan = (traceId: string, span: Span) => ({
	traceId,
	spanId: span.spanId,
	...(span.parentSpanId === undefined ? {} : { parentSpanId: span.parentSpanId }),
	...(span.traceState === undefined ? {} : { traceState: span.traceState }),
	flags: 1,
	name: span.name,
	kind: span.kind,
	startTimeUnixNano: nanoseconds(span.startUs),
	...(span.endUs === undefined ? {} : { endTimeUnixNano: nanoseconds(span.endUs) }),
	status: span.status,
	attributes: otlpAttributes(span.attributes),
	droppedAttributesCount: span.dropped?.attributes ?? 0,
	events: span.events.map((event) => ({
		name: event.name,
		timeUnixNano: nanoseconds(event.atUs),
		attributes: otlpAttributes(event.attributes),
	})),
	droppedEventsCount: span.dropped?.events ?? 0,
	links: span.links.map((link) => ({ ...link, attributes: otlpAttributes(link.attributes) })),
	droppedLinksCount: span.dropped?.links ?? 0,
});

const otlpLog = (log: Log) => ({
	timeUnixNano: nanoseconds(log.atUs),
	observedTimeUnixNano: nanoseconds(log.atUs + 350),
	...(log.severity === undefined
		? {}
		: { severityNumber: severityNumbers[log.severity], severityText: log.severity }),
	...(log.traceId === undefined ? {} : { traceId: log.traceId, spanId: log.spanId, flags: 1 }),
	...(log.eventName === undefined ? {} : { eventName: log.eventName }),
	body: otlpValue(log.body),
	attributes: otlpAttributes(log.attributes),
	droppedAttributesCount: log.droppedAttributes ?? 0,
});

const groupByService = <A>(
	records: ReadonlyArray<{ readonly service: Service; readonly value: A }>,
): ReadonlyArray<readonly [Service, ReadonlyArray<A>]> => {
	const groups = new Map<Service, Array<A>>();
	for (const { service, value } of records) {
		const group = groups.get(service);
		if (group === undefined) groups.set(service, [value]);
		else group.push(value);
	}
	return [...groups];
};

// ---------------------------------------------------------------------------------------------------------------------
// Delivery

class BelfryClient {
	constructor(readonly endpoint: string) {}

	async assertReady(): Promise<void> {
		const health = await fetch(`${this.endpoint}/api/health`)
			.then((response) => response.json() as Promise<{ status?: string; writerReady?: boolean }>)
			.catch(() => undefined);
		if (health?.writerReady !== true) {
			throw new Error(`No ready Belfry Daemon at ${this.endpoint}. Start one with: belfry web`);
		}
	}

	/** Traces and logs are separate requests, so an interrupted run can deliver one without the other. */
	async send(withSpans: ReadonlyArray<Recorder>, withLogs: ReadonlyArray<Recorder>): Promise<void> {
		const spans = groupByService(
			withSpans.flatMap((trace) =>
				trace.spans.map((span) => ({ service: span.service, value: otlpSpan(trace.traceId, span) })),
			),
		);
		const logs = groupByService(
			withLogs.flatMap((trace) => trace.logs.map((log) => ({ service: log.service, value: otlpLog(log) }))),
		);
		if (spans.length > 0) {
			await this.#post("/v1/traces", {
				resourceSpans: spans.map(([service, records]) => ({
					resource: otlpResource(service),
					scopeSpans: [{ scope: { name: service.scope }, spans: records }],
				})),
			});
		}
		if (logs.length > 0) {
			await this.#post("/v1/logs", {
				resourceLogs: logs.map(([service, records]) => ({
					resource: otlpResource(service),
					scopeLogs: [{ scope: { name: service.scope }, logRecords: records }],
				})),
			});
		}
	}

	/** Trace IDs of the demo traces, or of the traces with demo logs, already in the Store. */
	async storedTraceIds(signal: "traces" | "logs", fromUs: number, toUs: number): Promise<Set<string>> {
		const traceIds = new Set<string>();
		let cursor: string | undefined;
		do {
			const page = (await this.#post(`/api/${signal}/search`, {
				fromNs: nanoseconds(fromUs),
				toNs: nanoseconds(toUs),
				services: [
					...services.map(({ name, namespace, environment }) => ({ name, namespace, environment })),
					{ name: "unknown_service" },
				],
				attributes: [],
				sort: "newest",
				limit: queryPageSize,
				cursor,
			})) as { items: ReadonlyArray<{ traceId?: string | null }>; nextCursor?: string | null };
			for (const { traceId } of page.items) if (typeof traceId === "string") traceIds.add(traceId);
			cursor = page.nextCursor ?? undefined;
		} while (cursor !== undefined);
		return traceIds;
	}

	async #post(path: string, body: unknown): Promise<unknown> {
		const response = await fetch(`${this.endpoint}${path}`, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify(body),
		});
		if (!response.ok) throw new Error(`POST ${path} returned ${response.status}: ${await response.text()}`);
		return response.json();
	}
}

const nowUs = (): number => Date.now() * 1_000;
const minuteAt = (microseconds: number): number => Math.floor(microseconds / minuteUs);
const sum = (values: ReadonlyArray<number>): number => values.reduce((total, value) => total + value, 0);

const main = async (): Promise<void> => {
	const { values } = parseArgs({
		options: {
			days: { type: "string", default: "1" },
			live: { type: "boolean", default: false },
			endpoint: { type: "string", default: "http://127.0.0.1:4318" },
		},
	});
	const days = Number(values.days);
	if (!(days > 0 && days <= maximumDays)) {
		throw new Error(
			`--days must be above 0 and at most ${maximumDays}; more would exceed Belfry's default size limit.`,
		);
	}
	const client = new BelfryClient(values.endpoint.replace(/\/$/u, ""));
	await client.assertReady();

	const startedUs = nowUs();
	const firstMinute = minuteAt(startedUs - days * 1_440 * minuteUs);
	let nextMinute = firstMinute;
	/** Recorded traces that have not finished yet on the wall clock. */
	let unfinished: Array<Recorder> = [];
	/** Return traces that finished since the last call, recording any newly started minutes. */
	const finishedBy = (timeUs: number): ReadonlyArray<Recorder> => {
		for (; nextMinute <= minuteAt(timeUs); nextMinute += 1) {
			unfinished.push(...recordMinute(nextMinute, nextMinute > minuteAt(timeUs) - busyMinutes));
		}
		const finished = unfinished.filter((trace) => trace.completeUs <= timeUs);
		unfinished = unfinished.filter((trace) => trace.completeUs > timeUs);
		return finished;
	};

	const searchFromUs = (firstMinute - longestTraceMinutes) * minuteUs;
	const [storedTraces, storedLogs] = await Promise.all([
		client.storedTraceIds("traces", searchFromUs, startedUs),
		client.storedTraceIds("logs", searchFromUs, startedUs),
	]);
	const needsSpans = (trace: Recorder) => !storedTraces.has(trace.traceId);
	const needsLogs = (trace: Recorder) => trace.logs.length > 0 && !storedLogs.has(trace.traceId);
	const missing = finishedBy(startedUs).filter((trace) => needsSpans(trace) || needsLogs(trace));
	/** Send in bounded requests: a live session that resumes after a long sleep has as much to deliver as a backfill. */
	const deliver = async (traces: ReadonlyArray<Recorder>, onProgress: (sent: number) => void = () => {}) => {
		let batch: Array<Recorder> = [];
		for (const [index, trace] of traces.entries()) {
			batch.push(trace);
			const records = sum(batch.map(({ spans, logs }) => spans.length + logs.length));
			if (records < batchRecords && index < traces.length - 1) continue;
			await client.send(batch.filter(needsSpans), batch.filter(needsLogs));
			batch = [];
			onProgress(index + 1);
		}
	};
	await deliver(missing, (sent) => {
		if (process.stdout.isTTY) process.stdout.write(`\rSent ${sent} of ${missing.length} traces`);
	});
	if (process.stdout.isTTY && missing.length > 0) process.stdout.write("\n");
	const addedTraces = missing.filter(needsSpans);
	console.log(
		`Added ${addedTraces.length} traces, ${sum(addedTraces.map(({ spans }) => spans.length))} spans, and ` +
			`${sum(missing.filter(needsLogs).map(({ logs }) => logs.length))} logs covering ${days} day(s); ` +
			`${storedTraces.size} demo traces were already there.`,
	);
	console.log(`Open ${client.endpoint}/traces`);

	if (!values.live) return;
	console.log("Sending live traffic. Press Ctrl+C to stop.");
	while (true) {
		await Bun.sleep(2_000);
		await deliver(finishedBy(nowUs()));
	}
};

await main().catch((error: unknown) => {
	console.error(error instanceof Error ? error.message : error);
	process.exit(1);
});
