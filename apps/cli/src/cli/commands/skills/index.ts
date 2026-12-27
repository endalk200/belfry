import { BelfryConfig } from "@belfry/config";
import { Console, Effect, Option, Schema } from "effect";
import { Command, Flag, Prompt } from "effect/cli";

import {
	type AgentName,
	agentNames,
	type InstallLocation,
	installSkills,
	SkillInstallError,
	type SkillResult,
	updateSkills,
} from "../../../skills/installer.js";

export class SkillsFailure extends Schema.TaggedError<SkillsFailure>()("SkillsFailure", {
	code: Schema.Literals(["missing_choice", "conflicting_choice", "install_failed", "not_installed"]),
	message: Schema.String,
}) {}

const forceFlag = Flag.Boolean("force").pipe(
	Flag.withDefault(false),
	Flag.withDescription("Also replace copies that were edited or that Belfry did not install"),
);

const installFlags = {
	agent: Flag.Literals("agent", agentNames).pipe(
		Flag.withDescription("The coding agent to install for. Repeatable"),
		Flag.atLeast(0),
	),
	global: Flag.Boolean("global").pipe(
		Flag.withDefault(false),
		Flag.withDescription("Install in your home directory, for every project"),
	),
	project: Flag.Boolean("project").pipe(Flag.withDefault(false), Flag.withDescription("Install in this repository")),
	directory: Flag.String("directory").pipe(
		Flag.withMetavar("path"),
		Flag.withDescription("Install in this skills folder instead, such as one in a dotfiles repository"),
		Flag.optional,
	),
	force: forceFlag,
};

type InstallChoices = {
	readonly agent: ReadonlyArray<AgentName>;
	readonly global: boolean;
	readonly project: boolean;
	readonly directory: Option.Option<string>;
};

const isInteractive = (): boolean => process.stdin.isTTY === true && process.stdout.isTTY === true;

const chooseLocation = (choices: InstallChoices, interactive: boolean) =>
	Effect.gen(function* () {
		const scopes = [choices.global, choices.project, Option.isSome(choices.directory)].filter(Boolean).length;
		if (scopes > 1) {
			return yield* Effect.fail(
				new SkillsFailure({
					code: "conflicting_choice",
					message: "Choose one of --global, --project, and --directory.",
				}),
			);
		}
		if (Option.isSome(choices.directory)) return customDirectory(choices.directory.value);
		if (!interactive && (scopes === 0 || choices.agent.length === 0)) {
			return yield* Effect.fail(
				new SkillsFailure({
					code: "missing_choice",
					message: [
						"Say where to install the skills. For example:",
						"  belfry skills install --agent claude --project",
						"  belfry skills install --agent codex --agent opencode --global",
						"  belfry skills install --directory ~/dotfiles/.agents/skills",
					].join("\n"),
				}),
			);
		}
		const agents =
			choices.agent.length > 0
				? choices.agent
				: yield* Prompt.run(
						Prompt.MultiSelect<AgentName>({
							message: "Which coding agents do you use?",
							min: 1,
							choices: [
								{ title: "Claude", value: "claude", description: ".claude/skills" },
								{ title: "Codex", value: "codex", description: ".agents/skills" },
								{ title: "OpenCode", value: "opencode", description: ".agents/skills" },
							],
						}),
					);
		const kind = choices.global
			? "global"
			: choices.project
				? "project"
				: yield* Prompt.run(
						Prompt.Select<"global" | "project" | "directory">({
							message: "Where should the skills go?",
							choices: [
								{
									title: "This project",
									value: "project",
									description: "Shared through the repository",
								},
								{
									title: "Global",
									value: "global",
									description: "Your home directory, for every project",
								},
								{
									title: "Custom directory",
									value: "directory",
									description: "One copy in a folder you choose, such as a dotfiles repository",
								},
							],
						}),
					);
		if (kind !== "directory") return { kind, agents } satisfies InstallLocation;
		return customDirectory(
			yield* Prompt.run(
				Prompt.String({
					message: "Skills folder",
					validate: (path) =>
						path.trim() === "" ? Effect.fail("Enter the path of a folder.") : Effect.succeed(path),
				}),
			),
		);
	});

const customDirectory = (path: string): InstallLocation => ({ kind: "directory", path: path.trim() });

const attempt = <A>(operation: () => Promise<A>): Effect.Effect<A, SkillsFailure> =>
	Effect.tryPromise({
		try: operation,
		catch: (cause) =>
			new SkillsFailure({
				code: "install_failed",
				message: cause instanceof SkillInstallError || cause instanceof Error ? cause.message : String(cause),
			}),
	});

const describe = ({ outcome, path, skill }: SkillResult): string =>
	({
		installed: `Installed ${skill} in ${path}`,
		updated: `Updated ${skill} in ${path}`,
		current: `${skill} is up to date in ${path}`,
		edited: `Skipped ${skill} in ${path}, because it was edited. Use --force to replace it`,
		unmanaged: `Skipped ${skill} in ${path}, because Belfry did not install it. Use --force to replace it`,
		missing: `${skill} is no longer in ${path}, so Belfry will stop updating it`,
	})[outcome];

const installCommand = Command.make("install", installFlags, ({ force, ...choices }) =>
	Effect.gen(function* () {
		const configuration = yield* BelfryConfig;
		const location = yield* chooseLocation(choices, isInteractive());
		const results = yield* attempt(() =>
			installSkills({
				location,
				force,
				stateDirectory: configuration.daemon.stateDirectory,
				workingDirectory: process.cwd(),
			}),
		);
		yield* Console.log(results.map(describe).join("\n"));
		const skipped = results.filter(({ outcome }) => outcome === "edited" || outcome === "unmanaged");
		if (skipped.length > 0) {
			return yield* Effect.fail(
				new SkillsFailure({
					code: "not_installed",
					message: `${skipped.length} of ${results.length} skills were not installed.`,
				}),
			);
		}
	}),
).pipe(
	Command.withDescription(
		"Install Belfry's skills for coding agents: belfry-setup connects a project, and belfry-debug investigates with its telemetry. Asks for anything the flags leave out.",
	),
	Command.withShortDescription("Install the skills for coding agents"),
	Command.withExamples([
		{ command: "belfry skills install", description: "Choose agents and a location" },
		{
			command: "belfry skills install --agent claude --project",
			description: "Install for Claude in this repository",
		},
		{
			command: "belfry skills install --directory ~/dotfiles/.agents/skills",
			description: "Install one copy in a folder you manage yourself",
		},
	]),
);

const updateCommand = Command.make("update", { force: forceFlag }, ({ force }) =>
	Effect.gen(function* () {
		const configuration = yield* BelfryConfig;
		const results = yield* attempt(() =>
			updateSkills({ force, stateDirectory: configuration.daemon.stateDirectory }),
		);
		yield* Console.log(
			results.length === 0
				? "Belfry has not installed its skills on this machine. To install them, run: belfry skills install"
				: results.map(describe).join("\n"),
		);
	}),
).pipe(
	Command.withDescription(
		"Update every copy of the skills that Belfry installed to match this version. Edited copies are skipped.",
	),
	Command.withShortDescription("Update installed skills"),
	Command.withExamples([{ command: "belfry skills update", description: "Run after upgrading Belfry" }]),
);

export const skillsCommand = Command.make("skills").pipe(
	Command.withDescription("Install and update Belfry's skills for coding agents"),
	Command.withShortDescription("Manage skills for coding agents"),
	Command.withSubcommands([installCommand, updateCommand]),
);
