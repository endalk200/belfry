import { createServer } from "node:http";

import { logger } from "./logger.js";
import { addNote, listNotes } from "./notes.js";

const readBody = async (request) => {
	let body = "";
	for await (const chunk of request) body += chunk;
	return JSON.parse(body);
};

const server = createServer(async (request, response) => {
	const reply = (status, value) => {
		response.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(value));
	};
	try {
		if (request.method === "GET" && request.url === "/notes") return reply(200, await listNotes());
		if (request.method === "POST" && request.url === "/notes") {
			return reply(201, await addNote((await readBody(request)).text));
		}
		reply(404, { error: "not found" });
	} catch (error) {
		logger.error("request failed", { url: request.url, error: error.message });
		reply(500, { error: "internal error" });
	}
});

const port = Number(process.env.PORT);
server.listen(port, "127.0.0.1", () => logger.info("listening", { port }));
