import { type ServiceIdentity, serviceIdentityKey } from "@belfry/telemetry";

/** Keep a service's color stable across the picker, results, and waterfall. */
const colors = [
	"#b6ca6f",
	"#64d2c6",
	"#ef94c5",
	"#f4b56e",
	"#7ccce7",
	"#80a8ff",
	"#acd77d",
	"#ae98ff",
	"#e293cf",
	"#76bfe0",
];

export function serviceColor(service: ServiceIdentity): string {
	let hash = 0;
	for (const char of serviceIdentityKey(service)) hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
	return `color-mix(in srgb, ${colors[hash % colors.length]} var(--service-brightness), #191341)`;
}
