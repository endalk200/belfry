import { spawnSync } from "node:child_process";
import { chmod, cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import "./sync-cli-version.js";

const scriptDirectory = dirname(fileURLToPath(import.meta.url));
const repoRoot = join(scriptDirectory, "..");
const cliRoot = join(repoRoot, "apps", "cli");
const distDirectory = join(cliRoot, "dist");
const metadataDirectory = await mkdtemp(join(tmpdir(), "belfry-build-metadata-"));

const run = (command: string, args: ReadonlyArray<string>) => {
	const result = spawnSync(command, [...args], {
		cwd: repoRoot,
		encoding: "utf8",
		stdio: "inherit",
	});
	if (result.error !== undefined) throw new Error(`Could not start ${command}: ${result.error.message}`);
	if (result.status !== 0) process.exit(result.status ?? 1);
};

await rm(distDirectory, { force: true, recursive: true });
await mkdir(distDirectory, { recursive: true });

run("bun", [
	"build",
	join(cliRoot, "src", "bin.ts"),
	"--target=bun",
	"--format=esm",
	"--packages=bundle",
	`--outfile=${join(distDirectory, "bin.js")}`,
	`--metafile=${join(metadataDirectory, "cli.json")}`,
]);

run("bun", [
	"build",
	join(repoRoot, "packages", "ingestion", "src", "writer-worker.ts"),
	"--target=bun",
	"--format=esm",
	"--packages=bundle",
	`--outfile=${join(distDirectory, "writer-worker.js")}`,
	`--metafile=${join(metadataDirectory, "writer-worker.json")}`,
]);

run("bun", [
	"build",
	join(repoRoot, "packages", "daemon", "src", "query-worker.ts"),
	"--target=bun",
	"--format=esm",
	"--packages=bundle",
	`--outfile=${join(distDirectory, "query-worker.js")}`,
	`--metafile=${join(metadataDirectory, "query-worker.json")}`,
]);

await cp(join(repoRoot, "apps", "web", "dist"), join(distDirectory, "web"), { recursive: true });
await rm(join(distDirectory, "web", ".sbom-modules.json"), { force: true });

for (const skill of ["belfry-setup", "belfry-debug"]) {
	await cp(join(repoRoot, "skills", skill), join(distDirectory, "skills", skill), { recursive: true });
}

const licenseDirectory = join(distDirectory, "licenses");
const webModules = join(repoRoot, "apps", "web", "node_modules");
await mkdir(licenseDirectory, { recursive: true });
const thirdPartyLicenses = [
	["Effect-MIT.txt", join(repoRoot, "packages", "daemon", "node_modules", "effect", "LICENSE")],
	[
		"Effect-THIRD_PARTY_NOTICES.md",
		join(repoRoot, "packages", "daemon", "node_modules", "effect", "THIRD_PARTY_NOTICES.md"),
	],
	["OpenTelemetry-Apache-2.0.txt", join(repoRoot, "node_modules", "@opentelemetry", "api", "LICENSE")],
	["ProtobufJS-BSD-3-Clause.txt", join(repoRoot, "packages", "otlp-proto", "node_modules", "protobufjs", "LICENSE")],
	["React-MIT.txt", join(webModules, "react", "LICENSE")],
	["Geist-OFL-1.1.txt", join(webModules, "@fontsource-variable", "geist", "LICENSE")],
	["Geist-Mono-OFL-1.1.txt", join(webModules, "@fontsource-variable", "geist-mono", "LICENSE")],
	["Lucide-ISC-MIT.txt", join(webModules, "lucide-react", "LICENSE")],
	["toml-MIT.txt", join(repoRoot, "packages", "config", "node_modules", "toml", "LICENSE")],
] as const;
for (const [name, source] of thirdPartyLicenses) await cp(source, join(licenseDirectory, name));

// Effect vendors these parsers and keeps their notices only in source comments,
// which the bundler strips, so copy each notice out of the vendored module.
const effectSourceDirectory = join(repoRoot, "packages", "daemon", "node_modules", "effect", "src");
const vendoredNotices = [
	["ini-ISC.txt", join(effectSourceDirectory, "encoding", "Ini.ts")],
	["yaml-ISC.txt", join(effectSourceDirectory, "encoding", "Yaml.ts")],
] as const;
for (const [name, source] of vendoredNotices) {
	const notice = (await readFile(source, "utf8"))
		.match(/\/\*\n((?: \*.*\n)+?) \*\//gu)
		?.find((comment) => comment.includes("Copyright") && comment.includes("Permission to use"));
	if (notice === undefined) throw new Error(`Could not find the vendored license notice in ${source}.`);
	const text = notice
		.split("\n")
		.slice(1, -1)
		.map((line) => line.replace(/^ \*(?: |$)/u, ""))
		.join("\n");
	await writeFile(join(licenseDirectory, name), `${text.trim()}\n`);
}

run("bun", [
	"run",
	join(scriptDirectory, "generate-sbom.ts"),
	join(distDirectory, "SBOM.cdx.json"),
	join(metadataDirectory, "cli.json"),
	join(metadataDirectory, "writer-worker.json"),
	join(metadataDirectory, "query-worker.json"),
	join(repoRoot, "apps", "web", "dist", ".sbom-modules.json"),
]);

await rm(metadataDirectory, { force: true, recursive: true });

await chmod(join(distDirectory, "bin.js"), 0o755);
