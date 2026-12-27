import { findProduct } from "./catalog.js";
import { sendReceipt } from "./receipts.js";
import { log, withSpan } from "./telemetry.js";

export const placeOrder = async ({ customer, items }) => {
	const lines = [];
	for (const { quantity, sku } of items) {
		lines.push(
			await withSpan("price line", { "order.sku": sku, "order.quantity": quantity }, () =>
				priceLine(sku, quantity),
			),
		);
	}
	const total = roundToCents(lines.reduce((sum, line) => sum + line.amount, 0));
	const order = { id: crypto.randomUUID(), customer, lines, total };
	log("info", "order placed", { "order.total": total, customer });
	await withSpan("send receipt", { customer }, () => sendReceipt(order));
	return order;
};

const priceLine = async (sku, quantity) => {
	const product = await findProduct(sku);
	return { sku, quantity, amount: roundToCents(product.price * quantity) };
};

const roundToCents = (amount) => Number(amount.toFixed(2));
