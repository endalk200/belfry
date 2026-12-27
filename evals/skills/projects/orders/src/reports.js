import { allProducts } from "./catalog.js";
import { withSpan } from "./telemetry.js";

const warehouses = await Bun.file(new URL("../data/warehouses.json", import.meta.url)).json();

export const stockReport = async () => {
	const rows = [];
	for (const { host, id, link } of warehouses) {
		rows.push(
			await withSpan("read warehouse stock", { "warehouse.id": id, "warehouse.host": host }, () =>
				readStock(id, link),
			),
		);
	}
	return withSpan("summarize stock", { "report.rows": rows.length }, async () => {
		await Bun.sleep(15);
		return { products: allProducts().length, warehouses: rows };
	});
};

/** Stands in for a call to the warehouse, which answers as fast as its link allows. */
const readStock = async (id, link) => {
	await Bun.sleep({ fibre: 12, copper: 30, satellite: 1_900 }[link]);
	return { id, units: 120 };
};
