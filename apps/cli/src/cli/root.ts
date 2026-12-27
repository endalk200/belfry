import { Command } from "effect/cli";
import { configCommand } from "./commands/config/index.js";
import { daemonCommand } from "./commands/daemon/index.js";
import { databaseCommand } from "./commands/database/index.js";
import { doctorCommand } from "./commands/doctor.cmd.js";
import { skillsCommand } from "./commands/skills/index.js";
import { telemetryCommands } from "./commands/telemetry/index.js";
import { versionCommand } from "./commands/version.cmd.js";
import { startWebWorkspace, webCommand } from "./commands/web.cmd.js";

export const commandCatalog = [
	...telemetryCommands,
	doctorCommand,
	skillsCommand,
	webCommand,
	daemonCommand,
	databaseCommand,
	configCommand,
	versionCommand,
] as const;

export const makeRootCommand = (commands: typeof commandCatalog = commandCatalog) =>
	Command.make("belfry", {}, () => startWebWorkspace({ noOpen: false })).pipe(
		Command.withDescription(
			"Search the traces and logs your software sends while you develop it. Run without a command to open the browser Workspace.",
		),
		Command.withSubcommands(commands),
	);

export const rootCommand = makeRootCommand();
