type WorkerRequest = { readonly _tag?: string; readonly id?: string };
type WorkerGlobal = {
	onmessage: ((event: MessageEvent<WorkerRequest>) => void) | null;
	postMessage: (message: unknown) => void;
};

const worker = globalThis as unknown as WorkerGlobal;

// Exits without an "error" event: after answering maintenance, or instead of answering anything else.
worker.onmessage = (event) => {
	const id = event.data.id ?? "unknown";
	if (event.data._tag === "initialize") {
		worker.postMessage({ _tag: "ready", id });
		return;
	}
	if (event.data._tag === "maintenance") {
		worker.postMessage({ _tag: "maintenance-success", id });
		setTimeout(() => process.exit(1), 0);
		return;
	}
	process.exit(1);
};
