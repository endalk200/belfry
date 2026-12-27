import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { readdir, readFile, readlink } from "node:fs/promises";
import { join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";

export const skillNames = ["belfry-setup", "belfry-debug"] as const;
export type SkillName = (typeof skillNames)[number];

export type SkillFiles = ReadonlyMap<string, Uint8Array>;
export type BundledSkill = { readonly name: SkillName; readonly files: SkillFiles; readonly fingerprint: string };

/** The published package carries the skills beside its bundle. A source checkout reads the originals. */
const skillsRoot = (): string => {
	const candidates = ["./skills", "../../../../skills"].map((path) => fileURLToPath(new URL(path, import.meta.url)));
	const root = candidates.find((path) => skillNames.every((name) => existsSync(join(path, name, "SKILL.md"))));
	if (root === undefined) throw new Error("This Belfry installation does not include its skills. Reinstall it.");
	return root;
};

export const loadBundledSkills = async (): Promise<ReadonlyArray<BundledSkill>> => {
	const root = skillsRoot();
	return Promise.all(
		skillNames.map(async (name) => {
			const files = await readSkillFiles(join(root, name));
			return { name, files, fingerprint: fingerprintOf(files) };
		}),
	);
};

export const readSkillFiles = async (directory: string): Promise<SkillFiles> => {
	const entries = await readdir(directory, { recursive: true, withFileTypes: true });
	const files = await Promise.all(
		entries
			// Finder writes .DS_Store into any folder it opens, which is not an edit.
			.filter((entry) => !entry.isDirectory() && entry.name !== ".DS_Store")
			.map(async (entry) => {
				const path = join(entry.parentPath, entry.name);
				// A link is an edit, wherever it leads: Belfry only ever writes regular files.
				const content = entry.isSymbolicLink()
					? Buffer.from(`-> ${await readlink(path)}`)
					: await readFile(path);
				return [relative(directory, path).split(sep).join("/"), content] as const;
			}),
	);
	return new Map(files.sort(([left], [right]) => (left < right ? -1 : 1)));
};

export const fingerprintOf = (files: SkillFiles): string => {
	const hash = createHash("sha256");
	for (const [path, content] of files) hash.update(`${path}\0${content.byteLength}\0`).update(content);
	return hash.digest("hex");
};
