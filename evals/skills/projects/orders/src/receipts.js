import { log } from "./telemetry.js";

const mailServer = await Bun.file(new URL("../data/mail.json", import.meta.url)).json();

/** An order must not fail because its receipt could not be sent. */
export const sendReceipt = async (order) => {
	await Bun.sleep(4);
	const domain = mailServer.domains[order.customer] ?? mailServer.defaultDomain;
	if (mailServer.blocked.includes(domain)) {
		log("warn", `receipt not sent: mail server refused recipient domain ${domain}`, { "order.id": order.id });
		return;
	}
	log("info", "receipt sent", { "order.id": order.id });
};
