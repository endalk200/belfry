import { createHash, randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { chmod, lstat, mkdir, readdir, readFile, realpath, rename, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { Schema } from "effect";

import { type BundledSkill, fingerprintOf, loadBundledSkills, readSkillFiles, skillNames } from "./bundle.js";

export const agentNames = ["claude", "codex", "opencode"] as const;
export type AgentName = (typeof agentNames)[number];

/** Codex and OpenCode both read the shared `.agents` folder. Claude reads only its own. */
const agentFolders: Readonly<Record<AgentName, string>> = {
	claude: join(".claude", "skills"),
	codex: join(".agents", "skills"),
	opencode: join(".agents", "skills"),
};

export type InstallLocation =
	| { readonly kind: "global" | "project"; readonly agents: ReadonlyArray<AgentName> }
	| { readonly kind: "directory"; readonly path: string };

const RecordedInstallSchema = Schema.Struct({
	version: Schema.Literal(1),
	skill: Schema.Literals(skillNames),
	/** The skill's own folder, with every link resolved. */
	path: Schema.String,
	fingerprint: Schema.String,
});
type RecordedInstall = Omit<typeof RecordedInstallSchema.Type, "version">;

export type SkillResult = {
	readonly skill: string;
	readonly path: string;
	readonly outcome: "installed" | "updated" | "current" | "edited" | "unmanaged" | "missing";
};

export type RecordedState = "current" | "outdated" | "edited" | "missing";

export class SkillInstallError extends Error {}

export const installSkills = async (options: {
	readonly location: InstallLocation;
	readonly force: boolean;
	readonly stateDirectory: string;
	readonly workingDirectory: string;
}): Promise<ReadonlyArray<SkillResult>> => {
	const skills = await loadBundledSkills();
	// Resolved before anything is written, so a broken link fails the whole install instead of half of it.
	const parents = [
		...new Set(await Promise.all(destinations(options.location, options.workingDirectory).map(followLinks))),
	];
	const targets = new Map<string, BundledSkill>();
	for (const parent of parents) {
		for (const skill of skills) targets.set(await followLinks(join(parent, skill.name)), skill);
	}
	const results: Array<SkillResult> = [];
	for (const [path, skill] of targets) results.push(await place(skill, path, options));
	return results;
};

export const updateSkills = async (options: {
	readonly force: boolean;
	readonly stateDirectory: string;
}): Promise<ReadonlyArray<SkillResult>> => {
	const skills = new Map((await loadBundledSkills()).map((skill) => [skill.name, skill]));
	const results: Array<SkillResult> = [];
	const updated = new Set<string>();
	for (const install of await readRecords(options.stateDirectory)) {
		const skill = skills.get(install.skill);
		if (skill === undefined || !existsSync(install.path)) {
			await forget(options.stateDirectory, install.path);
			results.push({ skill: install.skill, path: install.path, outcome: "missing" });
			continue;
		}
		// The folder may have been moved and linked back since, for example into a dotfiles repository.
		const path = await followLinks(install.path);
		if (path !== install.path) {
			await remember(options.stateDirectory, { ...install, path });
			await forget(options.stateDirectory, install.path);
		}
		if (updated.has(path)) continue;
		updated.add(path);
		results.push(await place(skill, path, options));
	}
	return results;
};

export const inspectSkills = async (
	stateDirectory: string,
): Promise<ReadonlyArray<RecordedInstall & { readonly state: RecordedState }>> => {
	const skills = new Map((await loadBundledSkills()).map((skill) => [skill.name, skill]));
	const installs = await readRecords(stateDirectory);
	return Promise.all(
		installs.map(async (install) => {
			if (!existsSync(install.path)) return { ...install, state: "missing" as const };
			const found = fingerprintOf(await readSkillFiles(install.path));
			const state =
				found === skills.get(install.skill)?.fingerprint
					? ("current" as const)
					: found === install.fingerprint
						? ("outdated" as const)
						: ("edited" as const);
			return { ...install, state };
		}),
	);
};

const destinations = (location: InstallLocation, workingDirectory: string): ReadonlyArray<string> => {
	if (location.kind === "directory") return [resolve(workingDirectory, expandHome(location.path))];
	const root = location.kind === "global" ? homedir() : projectRoot(workingDirectory);
	return [...new Set(location.agents.map((agent) => join(root, agentFolders[agent])))];
};

const expandHome = (path: string): string =>
	path === "~" ? homedir() : path.startsWith("~/") ? join(homedir(), path.slice(2)) : path;

export const projectRoot = (from: string): string => {
	for (let directory = resolve(from); ; directory = dirname(directory)) {
		if (existsSync(join(directory, ".git"))) return directory;
		if (dirname(directory) === directory) return resolve(from);
	}
};

/** The real location of a path that may not exist yet, found through its closest existing parent. */
const followLinks = async (path: string): Promise<string> => {
	const status = await lstat(path).catch((cause: unknown) => {
		if (isMissing(cause)) return undefined;
		throw new SkillInstallError(`Could not read ${path}: ${messageOf(cause)}`);
	});
	if (status === undefined) return join(await followLinks(dirname(path)), basename(path));
	const real = await realpath(path).catch(() => {
		throw new SkillInstallError(`${path} is a broken link. Repair or remove it, then install again.`);
	});
	if (!(await lstat(real)).isDirectory()) throw new SkillInstallError(`${path} is not a directory.`);
	return real;
};

const place = async (
	skill: BundledSkill,
	path: string,
	{ force, stateDirectory }: { readonly force: boolean; readonly stateDirectory: string },
): Promise<SkillResult> => {
	const found = existsSync(path) ? fingerprintOf(await readSkillFiles(path)) : undefined;
	const previous = (await readRecords(stateDirectory)).find((install) => install.path === path);
	const empty = found === fingerprintOf(new Map());
	if (found !== undefined && !empty && found !== skill.fingerprint && !force && found !== previous?.fingerprint) {
		return { skill: skill.name, path, outcome: previous === undefined ? "unmanaged" : "edited" };
	}
	if (found !== skill.fingerprint) {
		await replaceDirectory(skill, path, found !== undefined).catch((cause: unknown) => {
			throw new SkillInstallError(`Could not write ${path}: ${messageOf(cause)}`);
		});
	}
	await remember(stateDirectory, { skill: skill.name, path, fingerprint: skill.fingerprint });
	return {
		skill: skill.name,
		path,
		outcome: found === skill.fingerprint ? "current" : found === undefined || empty ? "installed" : "updated",
	};
};

/** Swaps in a finished copy, so an interruption never leaves an agent with half a skill. */
const replaceDirectory = async (skill: BundledSkill, path: string, exists: boolean): Promise<void> => {
	const suffix = randomUUID().slice(0, 8);
	const incoming = join(dirname(path), `.${skill.name}.${suffix}.new`);
	const outgoing = join(dirname(path), `.${skill.name}.${suffix}.old`);
	try {
		for (const [file, content] of skill.files) {
			await mkdir(dirname(join(incoming, file)), { recursive: true });
			await writeFile(join(incoming, file), content);
		}
		if (exists) await rename(path, outgoing);
		try {
			await rename(incoming, path);
		} catch (cause) {
			if (exists) await rename(outgoing, path);
			throw cause;
		}
		await rm(outgoing, { recursive: true, force: true });
	} finally {
		await rm(incoming, { recursive: true, force: true });
	}
};

/** One file per installed copy, so installs that run at the same time cannot overwrite each other's records. */
const recordsDirectory = (stateDirectory: string): string => join(stateDirectory, "skills");
const recordPath = (stateDirectory: string, path: string): string =>
	join(recordsDirectory(stateDirectory), `${createHash("sha256").update(path).digest("hex").slice(0, 32)}.json`);

const readRecords = async (stateDirectory: string): Promise<ReadonlyArray<RecordedInstall>> => {
	const directory = recordsDirectory(stateDirectory);
	const names = await readdir(directory).catch((cause: unknown) => {
		if (isMissing(cause)) return [];
		throw new SkillInstallError(`Could not read ${directory}: ${messageOf(cause)}`);
	});
	const records = await Promise.all(
		names
			.filter((name) => name.endsWith(".json"))
			.map(async (name) => {
				const path = join(directory, name);
				try {
					return Schema.decodeUnknownSync(RecordedInstallSchema)(JSON.parse(await readFile(path, "utf8")));
				} catch (cause) {
					// Removed by another command since the listing.
					if (isMissing(cause)) return undefined;
					throw new SkillInstallError(
						`Could not read ${path}. Remove that file, then install the skills again.`,
					);
				}
			}),
	);
	return records
		.filter((record) => record !== undefined)
		.sort((left, right) => (left.path < right.path ? -1 : 1))
		.map(({ version: _version, ...install }) => install);
};

const remember = async (stateDirectory: string, install: RecordedInstall): Promise<void> => {
	const path = recordPath(stateDirectory, install.path);
	const temporary = `${path}.${randomUUID()}.tmp`;
	await mkdir(dirname(path), { recursive: true, mode: 0o700 });
	await chmod(stateDirectory, 0o700);
	await writeFile(temporary, `${JSON.stringify({ version: 1, ...install }, undefined, "\t")}\n`, { mode: 0o600 });
	await rename(temporary, path);
};

const forget = (stateDirectory: string, path: string): Promise<void> =>
	rm(recordPath(stateDirectory, path), { force: true });

const isMissing = (cause: unknown): boolean =>
	typeof cause === "object" && cause !== null && "code" in cause && cause.code === "ENOENT";

const messageOf = (cause: unknown): string => (cause instanceof Error ? cause.message : String(cause));
