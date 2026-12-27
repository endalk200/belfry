const levels = ["debug", "info", "warn", "error"];
const minimum = levels.indexOf(process.env.LOG_LEVEL ?? "info");

const write =
	(level) =>
	(message, fields = {}) => {
		if (levels.indexOf(level) < minimum) return;
		console.log(JSON.stringify({ time: new Date().toISOString(), level, message, ...fields }));
	};

export const logger = { debug: write("debug"), info: write("info"), warn: write("warn"), error: write("error") };
