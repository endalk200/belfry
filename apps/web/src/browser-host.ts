import type { WorkspaceHost } from "@belfry/workspace";

export const browserHost: WorkspaceHost = {
	url: () => new URL(window.location.href),
	navigate: (url, mode) => window.history[mode === "push" ? "pushState" : "replaceState"]({}, "", url),
	onNavigated: (listener) => {
		window.addEventListener("popstate", listener);
		return () => window.removeEventListener("popstate", listener);
	},
	isVisible: () => document.visibilityState === "visible",
	onVisibilityChanged: (listener) => {
		document.addEventListener("visibilitychange", listener);
		return () => document.removeEventListener("visibilitychange", listener);
	},
};
