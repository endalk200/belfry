type WorkerRequest = { readonly _tag?: string; readonly id?: string };
type WorkerGlobal = {
	onmessage: ((event: MessageEvent<WorkerRequest>) => void) | null;
	postMessage: (message: unknown) => void;
};

const worker = globalThis as unknown as WorkerGlobal;

// Exits without an "error" event instead of answering a trace search. A restarted worker answers log searches.
worker.onmessage = (event) => {
	const id = event.data.id ?? "unknown";
	if (event.data._tag === "initialize") {
		worker.postMessage({ _tag: "ready", id });
		return;
	}
	if (event.data._tag === "search-logs") {
		worker.postMessage({
			_tag: "log-page",
			id,
			result: { items: [], bounds: { fromNs: "1", toNs: "2", limit: 1 }, truncated: false },
		});
		return;
	}
	process.exit(1);
};
