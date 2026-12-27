import { placeOrder } from "./orders.js";
import { stockReport } from "./reports.js";
import { withSpan } from "./telemetry.js";

const routes = {
	"POST /orders": async (request) => Response.json(await placeOrder(await request.json()), { status: 201 }),
	"GET /reports/stock": async () => Response.json(await stockReport()),
};

const server = Bun.serve({
	hostname: "127.0.0.1",
	port: Number(process.env.PORT ?? 3000),
	idleTimeout: 60,
	fetch(request) {
		const { pathname } = new URL(request.url);
		const name = `${request.method} ${pathname}`;
		const route = routes[name];
		if (route === undefined) return Response.json({ error: "not found" }, { status: 404 });
		return withSpan(name, { "http.request.method": request.method, "http.route": pathname }, () =>
			route(request),
		).catch(() => Response.json({ error: "Something went wrong" }, { status: 500 }));
	},
});

console.log(`Orders API on ${server.url}`);
