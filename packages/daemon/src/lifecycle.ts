import type { FileHandle } from "node:fs/promises";
import { chmod, mkdir, open, readFile, rename, stat, unlink, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import type { BelfryConfiguration } from "@belfry/config";
import { HealthSchema } from "@belfry/query-api";
import { Context, Effect, Layer, Schema } from "effect";

const DaemonProcessIdentityFields = {
	pid: Schema.Number,
	startedAt: Schema.Number,
	nonce: Schema.String,
	endpoint: Schema.String,
};

const DaemonRegistryBaseFields = {
	...DaemonProcessIdentityFields,
};

export const DaemonRegistrySchema = Schema.Struct({
	version: Schema.Literal(2),
	...DaemonRegistryBaseFields,
	serviceVersion: Schema.String,
});
export type DaemonRegistry = typeof DaemonRegistrySchema.Type;

const VersionOneDaemonRegistrySchema = Schema.Struct({
	version: Schema.Literal(1),
	...DaemonRegistryBaseFields,
	serviceVersion: Schema.String,
});
type VersionOneDaemonRegistry = typeof VersionOneDaemonRegistrySchema.Type;

const LegacyDaemonRegistrySchema = Schema.Struct({
	version: Schema.Literal(1),
	...DaemonRegistryBaseFields,
});
type LegacyDaemonRegistry = typeof LegacyDaemonRegistrySchema.Type;
type CompatibleDaemonRegistry = DaemonRegistry | VersionOneDaemonRegistry | LegacyDaemonRegistry;

const DaemonRegistryReadSchema = Schema.Union(
	[
		Schema.Struct({
			_tag: Schema.tagDefaultOmit("current"),
			...DaemonRegistrySchema.fields,
		}),
		Schema.Struct({
			_tag: Schema.tagDefaultOmit("versionOne"),
			...VersionOneDaemonRegistrySchema.fields,
		}),
		Schema.Struct({
			_tag: Schema.tagDefaultOmit("legacy"),
			...LegacyDaemonRegistrySchema.fields,
		}),
	],
	{ mode: "oneOf" },
);

const LegacyDaemonIdentitySchema = Schema.Struct(DaemonProcessIdentityFields);

const LegacyHealthSchema = Schema.Struct({
	status: Schema.Literals(["starting", "ok", "degraded", "stopping"]),
	live: Schema.Boolean,
	migrationReady: Schema.Boolean,
	writerReady: Schema.Boolean,
	readsAvailable: Schema.Boolean,
	queueDepth: Schema.Number,
	queueBytes: Schema.BigIntFromString,
	databaseSizeBytes: Schema.BigIntFromString,
	daemon: Schema.optional(LegacyDaemonIdentitySchema),
	message: Schema.optional(Schema.String),
});

const DaemonHealthReadSchema = Schema.Union([
	Schema.Struct({
		_tag: Schema.tagDefaultOmit("current"),
		...HealthSchema.fields,
	}),
	Schema.Struct({
		_tag: Schema.tagDefaultOmit("legacy"),
		...LegacyHealthSchema.fields,
	}),
]);

export type DaemonStatus =
	| { readonly state: "stopped"; readonly message: string }
	| { readonly state: "running"; readonly registry: CompatibleDaemonRegistry; readonly message: string }
	| {
			readonly state: "stale" | "unhealthy";
			readonly registry?: CompatibleDaemonRegistry;
			readonly message: string;
	  };

export type DaemonStartResult = {
	readonly adopted: boolean;
	readonly registry: DaemonRegistry;
};

/** A verified Daemon that may run another Belfry version than this process. */
export type DaemonAdoption = {
	readonly started: boolean;
	readonly registry: CompatibleDaemonRegistry;
};

export class DaemonLifecycleFailure extends Schema.TaggedError<DaemonLifecycleFailure>()("DaemonLifecycleFailure", {
	code: Schema.Literals([
		"already_running",
		"not_running",
		"start_timeout",
		"stop_timeout",
		"port_conflict",
		"registry_invalid",
		"identity_mismatch",
		"spawn_failed",
		"state_unavailable",
	]),
	message: Schema.String,
}) {}

export type DaemonManagerService = {
	readonly status: Effect.Effect<DaemonStatus>;
	readonly withStoppedDaemonLock: <A, E, R>(
		effect: Effect.Effect<A, E, R>,
	) => Effect.Effect<A, E | DaemonLifecycleFailure, R>;
	readonly start: Effect.Effect<DaemonStartResult, DaemonLifecycleFailure>;
	/** Uses a running Daemon of any version, and starts one only when none is running. Never replaces a Daemon. */
	readonly adoptAnyVersion: Effect.Effect<DaemonAdoption, DaemonLifecycleFailure>;
	readonly stop: Effect.Effect<CompatibleDaemonRegistry, DaemonLifecycleFailure>;
	readonly restart: Effect.Effect<DaemonStartResult, DaemonLifecycleFailure>;
	readonly serve: Effect.Effect<never, DaemonLifecycleFailure, import("effect").Scope.Scope>;
};

export type DaemonManagerOptions = {
	readonly configuration: BelfryConfiguration;
	readonly command?: ReadonlyArray<string> | undefined;
	readonly serviceVersion?: string | undefined;
};

export class DaemonManager extends Context.Service<DaemonManager, DaemonManagerService>()(
	"@belfry/daemon/DaemonManager",
) {
	static readonly layer = (options: DaemonManagerOptions) => Layer.succeed(DaemonManager, makeDaemonManager(options));
}

export const makeDaemonManager = (options: DaemonManagerOptions): DaemonManagerService => {
	const config = options.configuration;
	const serviceVersion = options.serviceVersion ?? "development";
	const startupLockPath = `${config.daemon.lockPath}.startup`;

	const status: Effect.Effect<DaemonStatus> = readRegistryWithLockFallback(
		config.daemon.registryPath,
		config.daemon.lockPath,
	).pipe(
		Effect.flatMap((registry) => {
			if (registry === undefined) {
				return Effect.succeed<DaemonStatus>({ state: "stopped", message: "Belfry Daemon is stopped." });
			}
			if (!processExists(registry.pid)) {
				return Effect.succeed<DaemonStatus>({
					state: "stale",
					registry,
					message: `Daemon registry points to exited process ${registry.pid}; run belfry daemon start to recover.`,
				});
			}
			return verifyIdentity(registry).pipe(
				Effect.match({
					onFailure: (message): DaemonStatus => ({
						state: "unhealthy",
						registry,
						message,
					}),
					onSuccess: (): DaemonStatus => ({
						state: "running",
						registry,
						message: `Belfry Daemon ${registry.pid} is healthy at ${registry.endpoint}.`,
					}),
				}),
			);
		}),
		Effect.catch(() =>
			Effect.succeed<DaemonStatus>({
				state: "stale",
				message: "Daemon registry is unreadable; start will repair it.",
			}),
		),
	);

	const startUnless = <A>(
		adopt: (current: DaemonStatus) => Effect.Effect<A | undefined, DaemonLifecycleFailure>,
		started: (registry: DaemonRegistry) => A,
	): Effect.Effect<A, DaemonLifecycleFailure> =>
		ensureStateDirectory(config.daemon.stateDirectory).pipe(
			Effect.flatMap(() =>
				withFileLock(
					startupLockPath,
					config.daemon.startupTimeoutMs,
					Effect.gen(function* () {
						const current = yield* status;
						const adopted = yield* adopt(current);
						if (adopted !== undefined) return adopted;
						if (
							current.state === "unhealthy" &&
							current.registry !== undefined &&
							processExists(current.registry.pid)
						) {
							return yield* Effect.fail(
								new DaemonLifecycleFailure({
									code: "identity_mismatch",
									message: `${current.message} Refusing to adopt or terminate an unverified process. Stop it explicitly or choose another loopback port.`,
								}),
							);
						}
						yield* cleanupStaleFiles(config);
						yield* spawnDaemon(options.command ?? defaultDaemonCommand(), config.daemon.stateDirectory);
						return started(yield* waitForRunning(status, config.daemon.startupTimeoutMs, serviceVersion));
					}),
				),
			),
		);

	const start = startUnless<DaemonStartResult>(
		(current) =>
			Effect.gen(function* () {
				if (current.state !== "running") return undefined;
				if (isCurrentDaemonRegistry(current.registry) && current.registry.serviceVersion === serviceVersion) {
					yield* writeRegistry(config.daemon.registryPath, current.registry);
					return { adopted: true, registry: current.registry };
				}
				yield* terminateDaemon(current.registry);
				return undefined;
			}),
		(registry) => ({ adopted: false, registry }),
	);

	const runningDaemon = (current: DaemonStatus): DaemonAdoption | undefined =>
		current.state === "running" ? { started: false, registry: current.registry } : undefined;

	const adoptAnyVersion: Effect.Effect<DaemonAdoption, DaemonLifecycleFailure> = Effect.gen(function* () {
		let current = yield* status;
		// A Daemon under load can miss one health deadline, which looks the same as an unverified process.
		for (let attempt = 0; attempt < 3 && current.state === "unhealthy"; attempt += 1) {
			yield* Effect.sleep(100);
			current = yield* status;
		}
		return (
			runningDaemon(current) ??
			(yield* startUnless(
				(latest) => Effect.succeed(runningDaemon(latest)),
				(registry): DaemonAdoption => ({ started: true, registry }),
			))
		);
	});

	const withStoppedDaemonLock = <A, E, R>(
		effect: Effect.Effect<A, E, R>,
	): Effect.Effect<A, E | DaemonLifecycleFailure, R> =>
		ensureStateDirectory(config.daemon.stateDirectory).pipe(
			Effect.flatMap(() =>
				withFileLock(
					startupLockPath,
					config.daemon.startupTimeoutMs,
					Effect.gen(function* () {
						const current = yield* status;
						const positivelyStopped =
							current.state === "stopped" ||
							(current.state === "stale" &&
								current.registry !== undefined &&
								!processExists(current.registry.pid));
						if (!positivelyStopped) {
							return yield* Effect.fail(
								new DaemonLifecycleFailure({
									code: current.state === "running" ? "already_running" : "identity_mismatch",
									message: `${current.message} Direct write maintenance requires a positively verified stopped Daemon.`,
								}),
							);
						}
						if (current.state === "stale") yield* cleanupStaleFiles(config);
						return yield* Effect.acquireUseRelease(
							acquireDaemonLock(config.daemon.lockPath),
							() => effect,
							(handle) => releaseDaemonLock(handle, config.daemon.lockPath),
						);
					}),
				),
			),
		);

	const terminateDaemon = (registry: CompatibleDaemonRegistry) =>
		Effect.gen(function* () {
			if (registry.pid === process.pid) {
				return yield* Effect.fail(
					new DaemonLifecycleFailure({
						code: "identity_mismatch",
						message: "The foreground Daemon cannot stop itself through its manager.",
					}),
				);
			}
			yield* Effect.try({
				try: () => process.kill(registry.pid, "SIGTERM"),
				catch: (cause) =>
					new DaemonLifecycleFailure({
						code: "identity_mismatch",
						message: `Could not signal verified Daemon ${registry.pid}: ${errorMessage(cause)}`,
					}),
			});
			yield* waitForStopped(registry.pid, config.daemon.shutdownTimeoutMs);
			yield* removeIfExists(config.daemon.registryPath);
			yield* removeIfExists(config.daemon.lockPath);
			return registry;
		});

	const stop = Effect.gen(function* () {
		const current = yield* status;
		if (current.state !== "running") {
			return yield* Effect.fail(new DaemonLifecycleFailure({ code: "not_running", message: current.message }));
		}
		return yield* terminateDaemon(current.registry);
	});

	const restart = stop.pipe(
		Effect.catchTag("DaemonLifecycleFailure", (error) =>
			error.code === "not_running" ? Effect.void : Effect.fail(error),
		),
		Effect.flatMap(() => start),
	);

	const serve = Effect.gen(function* () {
		yield* ensureStateDirectory(config.daemon.stateDirectory);
		const daemonLock = yield* acquireDaemonLock(config.daemon.lockPath);
		yield* Effect.addFinalizer(() => releaseDaemonLock(daemonLock, config.daemon.lockPath));
		const serverModule = yield* Effect.tryPromise({
			try: () => import("./server.js"),
			catch: (cause) =>
				new DaemonLifecycleFailure({
					code: "state_unavailable",
					message: `Could not load the Daemon server runtime: ${errorMessage(cause)}`,
				}),
		});
		const server = yield* serverModule.startDaemonServer({ configuration: config, serviceVersion }).pipe(
			Effect.mapError(
				(error) =>
					new DaemonLifecycleFailure({
						code: error.code === "listen_failed" ? "port_conflict" : "state_unavailable",
						message: `${error.message} Check belfry daemon status and the configured loopback port.`,
					}),
			),
		);
		const registry: DaemonRegistry = {
			version: 2,
			pid: process.pid,
			startedAt: server.startedAt,
			nonce: server.nonce,
			endpoint: server.endpoint,
			serviceVersion,
		};
		yield* writeRegistry(config.daemon.registryPath, registry);
		yield* Effect.tryPromise({
			try: async () => {
				await daemonLock.truncate(0);
				await daemonLock.writeFile(JSON.stringify(registry));
			},
			catch: (cause) =>
				new DaemonLifecycleFailure({
					code: "state_unavailable",
					message: `Could not record the Daemon lock identity: ${errorMessage(cause)}`,
				}),
		});
		yield* Effect.addFinalizer(() => removeRegistryIfOwned(config.daemon.registryPath, registry.nonce));
		yield* Effect.logInfo("Belfry Daemon ready", { endpoint: registry.endpoint, pid: registry.pid });
		return yield* Effect.never;
	});

	return { status, withStoppedDaemonLock, start, adoptAnyVersion, stop, restart, serve };
};

const readRegistry = (path: string): Effect.Effect<CompatibleDaemonRegistry | undefined, DaemonLifecycleFailure> =>
	Effect.tryPromise({
		try: async () => {
			try {
				const decoded = Schema.decodeUnknownSync(DaemonRegistryReadSchema, {
					onExcessProperty: "error",
				})(JSON.parse(await readFile(path, "utf8")));
				const { _tag: _, ...registry } = decoded;
				return registry;
			} catch (cause) {
				if (isFileCode(cause, "ENOENT")) return undefined;
				throw cause;
			}
		},
		catch: (cause) =>
			new DaemonLifecycleFailure({
				code: "registry_invalid",
				message: `Could not read ${path}: ${errorMessage(cause)}`,
			}),
	});

const readRegistryWithLockFallback = (
	registryPath: string,
	lockPath: string,
): Effect.Effect<CompatibleDaemonRegistry | undefined, DaemonLifecycleFailure> =>
	Effect.gen(function* () {
		const registry = yield* Effect.result(readRegistry(registryPath));
		if (registry._tag === "Success" && registry.success !== undefined) return registry.success;
		const lockRegistry = yield* Effect.result(readRegistry(lockPath));
		if (lockRegistry._tag === "Success" && lockRegistry.success !== undefined) return lockRegistry.success;
		if (registry._tag === "Failure") return yield* Effect.fail(registry.failure);
		if (lockRegistry._tag === "Failure") return yield* Effect.fail(lockRegistry.failure);
		return undefined;
	});

const writeRegistry = (path: string, registry: DaemonRegistry): Effect.Effect<void, DaemonLifecycleFailure> =>
	Effect.tryPromise({
		try: async () => {
			const temporary = `${path}.${registry.nonce}.tmp`;
			await writeFile(temporary, `${JSON.stringify(registry)}\n`, { mode: 0o600 });
			await rename(temporary, path);
		},
		catch: (cause) =>
			new DaemonLifecycleFailure({
				code: "state_unavailable",
				message: `Could not write the Daemon registry: ${errorMessage(cause)}`,
			}),
	});

const ensureStateDirectory = (path: string): Effect.Effect<void, DaemonLifecycleFailure> =>
	Effect.tryPromise({
		try: async () => {
			await mkdir(path, { recursive: true, mode: 0o700 });
			await chmod(path, 0o700);
		},
		catch: (cause) =>
			new DaemonLifecycleFailure({
				code: "state_unavailable",
				message: `Could not create the machine state directory ${path}: ${errorMessage(cause)}`,
			}),
	});

const verifyIdentity = (registry: CompatibleDaemonRegistry): Effect.Effect<void, string> =>
	Effect.tryPromise({
		try: async () => {
			const response = await fetch(`${registry.endpoint}/api/health`, { signal: AbortSignal.timeout(750) });
			if (!response.ok) throw new Error(`health returned HTTP ${response.status}`);
			const health = Schema.decodeUnknownSync(DaemonHealthReadSchema)(await response.json());
			const healthServiceVersion = health._tag === "current" ? health.daemon?.serviceVersion : undefined;
			const daemon = health.daemon;
			if (
				daemon === undefined ||
				daemon.pid !== registry.pid ||
				daemon.startedAt !== registry.startedAt ||
				daemon.nonce !== registry.nonce ||
				daemon.endpoint !== registry.endpoint ||
				healthServiceVersion !== daemonServiceVersion(registry)
			) {
				throw new Error("health identity does not match the registry");
			}
		},
		catch: (cause) =>
			`A process exists for registry PID ${registry.pid}, but Belfry could not verify its nonce, start time, and endpoint (${errorMessage(cause)}).`,
	});

const spawnDaemon = (
	command: ReadonlyArray<string>,
	stateDirectory: string,
): Effect.Effect<void, DaemonLifecycleFailure> =>
	Effect.try({
		try: () => {
			const child = Bun.spawn([...command], {
				cwd: stateDirectory,
				env: { ...process.env, BELFRY_DAEMON_CHILD: "1" },
				stdin: "ignore",
				stdout: "ignore",
				stderr: "ignore",
			});
			child.unref();
		},
		catch: (cause) =>
			new DaemonLifecycleFailure({
				code: "spawn_failed",
				message: `Could not launch the Bun Daemon process: ${errorMessage(cause)}. Run belfry daemon serve to inspect the foreground error.`,
			}),
	});

const defaultDaemonCommand = (): ReadonlyArray<string> => {
	const entry = process.argv[1];
	if (entry === undefined) return [process.execPath, "belfry", "daemon", "serve"];
	const absoluteEntry = resolve(entry);
	return absoluteEntry.endsWith(".ts")
		? [process.execPath, "--conditions=development", absoluteEntry, "daemon", "serve"]
		: [process.execPath, absoluteEntry, "daemon", "serve"];
};

const waitForRunning = (
	status: Effect.Effect<DaemonStatus>,
	timeoutMs: number,
	serviceVersion: string,
): Effect.Effect<DaemonRegistry, DaemonLifecycleFailure> =>
	Effect.gen(function* () {
		const started = Date.now();
		while (Date.now() - started < timeoutMs) {
			const current = yield* status;
			if (
				current.state === "running" &&
				isCurrentDaemonRegistry(current.registry) &&
				current.registry.serviceVersion === serviceVersion
			) {
				return current.registry;
			}
			yield* Effect.sleep(40);
		}
		return yield* Effect.fail(
			new DaemonLifecycleFailure({
				code: "start_timeout",
				message: `The Daemon did not become healthy within ${timeoutMs} ms. Run belfry daemon serve for a foreground diagnostic.`,
			}),
		);
	});

const waitForStopped = (pid: number, timeoutMs: number): Effect.Effect<void, DaemonLifecycleFailure> =>
	Effect.gen(function* () {
		const started = Date.now();
		while (Date.now() - started < timeoutMs) {
			if (!processExists(pid)) return;
			yield* Effect.sleep(40);
		}
		return yield* Effect.fail(
			new DaemonLifecycleFailure({
				code: "stop_timeout",
				message: `The Daemon did not stop within ${timeoutMs} ms: process ${pid} is still running`,
			}),
		);
	});

const withFileLock = <A, E, R>(
	path: string,
	timeoutMs: number,
	effect: Effect.Effect<A, E, R>,
): Effect.Effect<A, E | DaemonLifecycleFailure, R> =>
	Effect.scoped(
		Effect.gen(function* () {
			yield* Effect.uninterruptibleMask((restore) =>
				restore(acquireStartupLock(path, timeoutMs)).pipe(
					Effect.flatMap((handle) =>
						Effect.addFinalizer(() => releaseStartupLock(handle, path)).pipe(Effect.as(handle)),
					),
				),
			);
			return yield* effect;
		}),
	);

const acquireStartupLock = (path: string, timeoutMs: number): Effect.Effect<FileHandle, DaemonLifecycleFailure> =>
	Effect.gen(function* () {
		const started = Date.now();
		while (Date.now() - started < timeoutMs) {
			const acquired = yield* Effect.result(openStartupLock(path));
			if (acquired._tag === "Success") return acquired.success;
			if (!isFileCode(acquired.failure, "EEXIST")) {
				return yield* Effect.fail(
					new DaemonLifecycleFailure({
						code: "start_timeout",
						message: `Could not acquire the Daemon startup lock: ${errorMessage(acquired.failure)}`,
					}),
				);
			}
			const stale = yield* Effect.tryPromise(() => lockIsStale(path, timeoutMs)).pipe(
				Effect.catch(() => Effect.succeed(false)),
			);
			if (stale) yield* removeIfExists(path);
			else yield* Effect.sleep(25);
		}
		return yield* Effect.fail(
			new DaemonLifecycleFailure({
				code: "start_timeout",
				message: "Could not acquire the Daemon startup lock before the configured timeout.",
			}),
		);
	});

const openStartupLock = (path: string): Effect.Effect<FileHandle, unknown> =>
	Effect.tryPromise({
		try: async () => {
			const handle = await open(path, "wx", 0o600);
			try {
				await handle.writeFile(JSON.stringify({ pid: process.pid, startedAt: Date.now() }));
				return handle;
			} catch (cause) {
				await handle.close().catch(() => undefined);
				await unlink(path).catch(() => undefined);
				throw cause;
			}
		},
		catch: (cause) => cause,
	});

const releaseStartupLock = (handle: FileHandle, path: string): Effect.Effect<void> =>
	Effect.tryPromise(() => handle.close()).pipe(Effect.ignore, Effect.ensuring(removeIfExists(path)));

const acquireDaemonLock = (path: string): Effect.Effect<FileHandle, DaemonLifecycleFailure> =>
	Effect.tryPromise({
		try: () => open(path, "wx", 0o600),
		catch: (cause) =>
			new DaemonLifecycleFailure({
				code: isFileCode(cause, "EEXIST") ? "already_running" : "state_unavailable",
				message: isFileCode(cause, "EEXIST")
					? `A Daemon lock already exists at ${path}. Run belfry daemon status before removing a stale lock.`
					: `Could not create the Daemon lock: ${errorMessage(cause)}`,
			}),
	});

const releaseDaemonLock = (handle: FileHandle, path: string) =>
	Effect.tryPromise(() => handle.close()).pipe(Effect.ignore, Effect.ensuring(removeIfExists(path)));

const cleanupStaleFiles = (config: BelfryConfiguration) =>
	Effect.gen(function* () {
		yield* removeIfExists(config.daemon.registryPath);
		const stale = yield* Effect.tryPromise(() =>
			lockIsStale(config.daemon.lockPath, config.daemon.startupTimeoutMs),
		).pipe(Effect.catch(() => Effect.succeed(false)));
		if (stale) {
			yield* removeIfExists(config.daemon.lockPath);
		}
	});

const removeRegistryIfOwned = (path: string, nonce: string) =>
	readRegistry(path).pipe(
		Effect.flatMap((registry) => (registry?.nonce === nonce ? removeIfExists(path) : Effect.void)),
		Effect.ignore,
	);

const removeIfExists = (path: string): Effect.Effect<void> =>
	Effect.tryPromise(() => unlink(path).catch(() => undefined)).pipe(Effect.asVoid, Effect.ignore);

const lockIsStale = async (path: string, timeoutMs: number): Promise<boolean> => {
	try {
		const contents = await readFile(path, "utf8");
		const metadata = await stat(path);
		try {
			const parsed = JSON.parse(contents) as { pid?: unknown; endpoint?: unknown; nonce?: unknown };
			if (typeof parsed.pid === "number") {
				if (!processExists(parsed.pid)) return true;
				if (typeof parsed.endpoint === "string" && typeof parsed.nonce === "string") return false;
				return Date.now() - metadata.mtimeMs > Math.max(timeoutMs, 5_000);
			}
		} catch {
			// A crashed owner can leave an empty or partial lock; age is the bounded recovery signal.
		}
		return Date.now() - metadata.mtimeMs > Math.max(timeoutMs, 5_000);
	} catch (cause) {
		return isFileCode(cause, "ENOENT");
	}
};

const processExists = (pid: number): boolean => {
	try {
		process.kill(pid, 0);
		return true;
	} catch (cause) {
		return isFileCode(cause, "EPERM");
	}
};

const isCurrentDaemonRegistry = (registry: CompatibleDaemonRegistry): registry is DaemonRegistry =>
	registry.version === 2;

export const daemonServiceVersion = (registry: CompatibleDaemonRegistry): string | undefined =>
	"serviceVersion" in registry ? registry.serviceVersion : undefined;

const isFileCode = (cause: unknown, code: string): boolean =>
	typeof cause === "object" && cause !== null && "code" in cause && cause.code === code;

const errorMessage = (cause: unknown): string => (cause instanceof Error ? cause.message : String(cause));
