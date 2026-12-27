import { withSpan } from "./telemetry.js";

const products = await Bun.file(new URL("../data/products.json", import.meta.url)).json();

export const findProduct = (sku) =>
	withSpan("find product", { "product.sku": sku }, async () => {
		await Bun.sleep(3);
		const product = products.find((candidate) => candidate.sku === sku);
		if (product === undefined) throw new Error(`Unknown product ${sku}`);
		return product;
	});

export const allProducts = () => products;
