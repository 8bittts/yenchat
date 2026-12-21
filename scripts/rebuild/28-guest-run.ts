// One reference or candidate run in a disposable clone of the guest baseline
// (`_docs/16-rebuild.md` → Reference runs in the guest).
//
// It clones the stopped baseline, boots the clone (with the documented
// recovery when the boot scripts race), waits for the logged-in session,
// pushes a fixture home, installs the app under test from a verified DMG,
// writes the persistent-sessions preference, takes a control window, launches
// the app by path, records its pid, ends it by that pid, collects the state it
// wrote, stops and deletes the clone, and writes `rebuild/guest/runs/<id>.json`.
// Every step prints a marker the harness requires; a missing marker, an app
// that never started or an empty collection fails the run.
//
// Usage:
//   bun scripts/rebuild/28-guest-run.ts --ssh <target> --run-id <id> --fixture fresh|current|older-forms
//     --sessions on|off --work <scratch dir> --forbid <user>,<host>
//     [--baseline yen-ref-base] [--app reference | --app url:<https url> --sha256 <hex> --version <v>
//      | --app file:<local dmg> --sha256 <hex> --version <v>] [--wait 60] [--control 45]
//     [--config "key = value"]...
//   bun scripts/rebuild/28-guest-run.ts --ssh <target> --probe <name> --run-id <id> --work <scratch dir>
//     --forbid <user>,<host> [--trace] [--built <54 work folder>]
//
// `--built` (app probes only) installs the ReleaseLocal bundle of a
// `54-tracked-build.ts` work folder in place of the release
// (`lib/guest-built.ts`); the folder's stamp must be this tree's host inputs.
// `--built <tar>` installs the candidate's signed copy (`builtFromTar`),
// and the shell and reply probes accept it too.

import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
	canonicalJson,
	machinePrivacyContext,
	sha256,
} from "../lib/rebuild-data";
import { forbidFromArgs, privateTokenFindings } from "./17-guest-evaluation";
import { DEFAULT_BASELINE } from "./19-guest-baseline";
import { blockSwift, FIXTURE_RECORD } from "./62-fixture-home";
import { privacyText } from "./lib/app-replies";
import { writeChecked } from "./lib/checked-write";
import { bootGuest, instanceStatus, stopGuest } from "./lib/guest-boot";
import {
	type BuiltBundle,
	builtBundle,
	builtFromTar,
	checkBuiltInstall,
	installBuiltScript,
} from "./lib/guest-built";
import type { GuestNames } from "./lib/guest-collect";
import { collect, fixtureMatch, rawManifest } from "./lib/guest-record";
import {
	HOST_DISK_FLOOR_GIB,
	hostMeasure,
	inGuest,
	keyValues,
	LIMACTL,
	PRESSURE_CRITICAL,
	requireSafe,
	ssh,
	sshBytes,
	validInstanceName,
} from "./lib/guest-remote";
import { repliesFactsOf } from "./lib/guest-replies";
import {
	APP_PATH,
	APP_PROBE_WATCH_SECONDS,
	APP_PROBES,
	type AppProbe,
	appHomeScript,
	appProbeCommand,
	appWatchScript,
	CLI_PROBES,
	captureScript,
	cliExtractScript,
	collectScript,
	controlWaitScript,
	fixtureScript,
	identifyScript,
	installFromUrlScript,
	installPushedScript,
	launchScript,
	PROBE_COMMAND_LIMIT_SECONDS,
	PROBES,
	probeScript,
	RUN_DIR,
	sessionsScript,
	systemToolsScript,
	toolsScript,
} from "./lib/guest-run";
import { shellFactsOf } from "./lib/guest-shell";
import { uiFactsOf } from "./lib/guest-ui";
import { argValue, checkWorkDir, REPO_ROOT } from "./lib/host";
import { buildFixture, type HomeVariant } from "./lib/upgrade-fixture";

export const RUNS_DIR = "rebuild/guest/runs";
export const FIXTURES = ["fresh", "current", "older-forms"] as const;
export type FixtureName = (typeof FIXTURES)[number];
/** The config lines every fixture run appends: the fixture's shell and no update check. */
export const FIXTURE_OVERLAY = ["command = /bin/zsh", "auto-update = off"];

export interface RunParams {
	runId: string;
	fixture: FixtureName;
	sessions: boolean;
	app: {
		kind: "url" | "file";
		source: string;
		sha256: string;
		version: string;
	};
	waitSeconds: number;
	controlSeconds: number;
	config: string[];
}

/** A run id is a short lowercase name; it becomes the clone name and a file name. */
export function validRunId(id: string): boolean {
	return /^[a-z0-9][a-z0-9-]{1,30}$/.test(id);
}

export function cloneName(runId: string): string {
	const name = `yen-run-${runId}`;
	if (!validRunId(runId) || !validInstanceName(name))
		throw new Error("unsafe run id");
	return name;
}

/** The config lines a run writes: the fixture overlay for a fixture home, then the extra lines. */
export function overlayLines(fixture: FixtureName, extra: string[]): string[] {
	return [...(fixture === "fresh" ? [] : FIXTURE_OVERLAY), ...extra];
}

function multiArg(name: string): string[] {
	const out: string[] = [];
	process.argv.forEach((arg, i) => {
		if (arg === name && process.argv[i + 1] !== undefined)
			out.push(process.argv[i + 1] as string);
	});
	return out;
}

function referenceApp(): RunParams["app"] {
	const ref = JSON.parse(
		readFileSync(join(REPO_ROOT, "rebuild/reference.json"), "utf8"),
	) as {
		release: { url: string; sha256: string; version: string };
	};
	return {
		kind: "url",
		source: ref.release.url,
		sha256: ref.release.sha256,
		version: ref.release.version,
	};
}

/** The app under test: the pinned reference, or a URL or local DMG with its digest and version. */
function appFrom(argv: (name: string) => string | undefined): RunParams["app"] {
	const appArg = argv("--app") ?? "reference";
	if (appArg === "reference") return referenceApp();
	const [kind, ...rest] = appArg.split(":");
	const sha = argv("--sha256") ?? "";
	const version = argv("--version") ?? "";
	const known = kind === "url" || kind === "file";
	if (
		!known ||
		!/^[0-9a-f]{64}$/.test(sha) ||
		!/^[0-9][0-9.]*$/.test(version)
	) {
		throw new Error("--app url:<url>|file:<dmg> needs --sha256 and --version");
	}
	return {
		kind: kind as "url" | "file",
		source: rest.join(":"),
		sha256: sha,
		version,
	};
}

/** The run parameters from the command line; throws on any unsafe or missing value. */
export function parseParams(
	argv: (name: string) => string | undefined,
	config: string[],
): RunParams {
	const runId = argv("--run-id") ?? "";
	if (!validRunId(runId))
		throw new Error("--run-id must match ^[a-z0-9][a-z0-9-]{1,30}$");
	const fixture = argv("--fixture") as FixtureName;
	if (!FIXTURES.includes(fixture))
		throw new Error("--fixture must be fresh, current or older-forms");
	const sessions = argv("--sessions");
	if (sessions !== "on" && sessions !== "off")
		throw new Error("--sessions must be on or off");
	const app = appFrom(argv);
	const waitSeconds = Number(argv("--wait") ?? "60");
	const controlSeconds = Number(argv("--control") ?? "45");
	for (const line of config) {
		if (!/^[a-z-]+ = [A-Za-z0-9/._-]+$/.test(line))
			throw new Error(`unsafe --config line ${line}`);
	}
	return {
		runId,
		fixture,
		sessions: sessions === "on",
		app,
		waitSeconds,
		controlSeconds,
		config,
	};
}

export interface Step {
	name: string;
	seconds: number;
	markers: Record<string, string>;
}

/** Run one guest step and require its marker line. */
export function step(
	steps: Step[],
	target: string,
	clone: string,
	name: string,
	script: string,
	timeout = 900,
): Map<string, string> {
	const start = Date.now();
	const kv = keyValues(inGuest(target, clone, script, timeout));
	if (kv.get("marker") !== name)
		throw new Error(`step ${name} printed no marker`);
	const markers = Object.fromEntries(
		[...kv].filter(
			([k]) => !["home", "user", "host", "hostname", "darwin_user"].includes(k),
		),
	);
	steps.push({
		name,
		seconds: Math.round((Date.now() - start) / 1000),
		markers,
	});
	return kv;
}

/** Copy local bytes to a file in the clone's RUN_DIR; the digest is checked inside the guest by the next step. */
export function push(
	target: string,
	clone: string,
	data: Buffer,
	name: string,
): void {
	if (!/^[a-z.]+$/.test(name)) throw new Error("unsafe push name");
	const result = sshBytes(
		target,
		`${LIMACTL} shell --workdir / ${clone} /bin/dd of=${RUN_DIR}/${name} bs=1048576`,
		data,
		600,
	);
	if (result.status !== 0)
		throw new Error(`push of ${name} exited ${result.status}`);
}

function buildFixtureTar(
	work: string,
	variant: HomeVariant,
): { tar: Buffer; buildPath: string } {
	const buildPath = join(work, `fixture-${variant}`);
	buildFixture(buildPath, blockSwift(REPO_ROOT), variant);
	const tar = spawnSync("tar", ["-czf", "-", "-C", buildPath, "."], {
		maxBuffer: 256 * 1024 * 1024,
	});
	if (tar.status !== 0 || !tar.stdout || tar.stdout.length === 0)
		throw new Error("fixture tar failed");
	return { tar: tar.stdout, buildPath };
}

export function committedManifest(
	variant: HomeVariant,
): { path: string; kind: string; size: number; sha256: string }[] {
	const record = JSON.parse(
		readFileSync(join(REPO_ROOT, FIXTURE_RECORD), "utf8"),
	) as {
		entries: { path: string; kind: string; size: number; sha256: string }[];
		variants: Record<
			string,
			{
				entries: { path: string; kind: string; size: number; sha256: string }[];
			}
		>;
	};
	return variant === "current"
		? record.entries
		: (record.variants[variant]?.entries ?? []);
}

export interface Context {
	target: string;
	clone: string;
	params: RunParams;
	work: string;
	steps: Step[];
}

export function pushFixture(ctx: Context): Record<string, unknown> {
	const { target, clone, params, work, steps } = ctx;
	if (params.fixture === "fresh") {
		if (params.config.length > 0) {
			step(steps, target, clone, "config", configOnlyScript(params.config));
		}
		return { variant: "fresh", overlay: params.config };
	}
	const variant = params.fixture as HomeVariant;
	const { tar, buildPath } = buildFixtureTar(join(work, params.runId), variant);
	push(target, clone, tar, "fixture.tgz");
	const overlay = overlayLines(params.fixture, params.config);
	const kv = step(
		steps,
		target,
		clone,
		"fixture",
		fixtureScript(buildPath, sha256(tar), overlay),
	);
	if (kv.get("fixture_build_path_left") !== "0")
		throw new Error("fixture build path left in the guest copy");
	return { variant, overlay };
}

function configOnlyScript(lines: string[]): string {
	return `set -e
mkdir -p "$HOME/Library/Application Support/com.yenchat.yen"
${lines.map((l) => `printf '%s\\n' '${l}' >> "$HOME/Library/Application Support/com.yenchat.yen/config.yen"`).join("\n")}
echo "overlay_lines=${lines.length}"
echo "marker=config"
`;
}

export interface CheckoutCli {
	archive: Buffer;
	record: {
		/** The git tree of `yen-cli` at HEAD, which a rebase keeps when the content is unchanged. */
		tree: string;
		archive_sha256: string;
		/** Every pushed file, relative to the bundle's Resources folder, with its SHA-256. */
		files: Record<string, string>;
	};
}

const CLI_PARTS = ["yen-cli/bin/yen", "yen-cli/lib", "yen-cli/commands"];

function gitOut(args: string[], root: string): Buffer {
	const result = spawnSync("git", args, {
		cwd: root,
		maxBuffer: 64 * 1024 * 1024,
	});
	if (result.status !== 0 || !result.stdout)
		throw new Error(`git ${args[0]} exited ${result.status}`);
	return result.stdout;
}

/**
 * The committed CLI at HEAD as a gzipped archive, with the digest of every
 * file in it. A working tree that differs from HEAD under `yen-cli` is
 * refused, so a probe never runs uncommitted code.
 */
export function checkoutCli(root = REPO_ROOT): CheckoutCli {
	const dirty = gitOut(
		["status", "--porcelain", "--untracked-files=all", "--", ...CLI_PARTS],
		root,
	).toString("utf8");
	if (dirty.trim() !== "")
		throw new Error("yen-cli differs from HEAD; commit it before a probe");
	const names = gitOut(
		["ls-tree", "-r", "--name-only", "HEAD", "--", ...CLI_PARTS],
		root,
	)
		.toString("utf8")
		.split("\n")
		.filter(Boolean);
	if (!names.includes("yen-cli/bin/yen") || names.length < 2)
		throw new Error("HEAD has no yen-cli to push");
	const files: Record<string, string> = {};
	for (const name of names) {
		files[name.replace(/^yen-cli\//, "")] = sha256(
			gitOut(["show", `HEAD:${name}`], root),
		);
	}
	const archive = gitOut(
		["archive", "--format=tar.gz", "HEAD", "--", ...CLI_PARTS],
		root,
	);
	return {
		archive,
		record: {
			tree: gitOut(["rev-parse", "HEAD:yen-cli"], root).toString("utf8").trim(),
			archive_sha256: sha256(archive),
			files,
		},
	};
}

export function install(ctx: Context): Map<string, string> {
	const { target, clone, params, steps } = ctx;
	let kv: Map<string, string>;
	if (params.app.kind === "url") {
		kv = step(
			steps,
			target,
			clone,
			"install",
			installFromUrlScript(params.app.source, params.app.sha256),
		);
	} else {
		push(target, clone, readFileSync(params.app.source), "app.dmg");
		kv = step(
			steps,
			target,
			clone,
			"install",
			installPushedScript(params.app.sha256),
		);
	}
	if (kv.get("version") !== params.app.version)
		throw new Error(
			`installed version ${kv.get("version")} is not ${params.app.version}`,
		);
	if (kv.get("codesign") !== "verified" || kv.get("dmg_sha256") !== "verified")
		throw new Error("artifact not verified");
	return kv;
}

/** The guest part of a run; returns the names, launch time and raw output folder. */
function guestPart(ctx: Context): {
	names: GuestNames;
	launch: Map<string, string>;
	outDir: string;
	fixture: Record<string, unknown>;
	install: Map<string, string>;
} {
	const { target, clone, params, work, steps } = ctx;
	const id = step(steps, target, clone, "identify", identifyScript());
	const names: GuestNames = {
		home: id.get("home") ?? "",
		user: id.get("user") ?? "",
		host: id.get("host") ?? "",
		darwinUser: id.get("darwin_user") ?? "",
	};
	if (!names.home || !names.user || !names.darwinUser)
		throw new Error("guest names missing");
	step(steps, target, clone, "tools", toolsScript());
	const fixture = pushFixture(ctx);
	const installed = install(ctx);
	const sessions = step(
		steps,
		target,
		clone,
		"sessions",
		sessionsScript(params.sessions),
	);
	if (sessions.get("sessions_type") !== "boolean")
		throw new Error("sessions preference is not a Boolean");
	step(steps, target, clone, "capture-control", captureScript("control"));
	step(
		steps,
		target,
		clone,
		"control-wait",
		controlWaitScript(params.controlSeconds),
		params.controlSeconds + 60,
	);
	step(steps, target, clone, "capture-before", captureScript("before"));
	const launch = step(
		steps,
		target,
		clone,
		"launch",
		launchScript(params.waitSeconds, Math.min(45, params.waitSeconds)),
		params.waitSeconds + 180,
	);
	if (
		launch.get("app_executable") !== "/Applications/YEN.app/Contents/MacOS/yen"
	)
		throw new Error("the recorded pid is not the installed app");
	if (launch.get("app_version") !== params.app.version)
		throw new Error("the running app reports another version");
	step(steps, target, clone, "capture-after", captureScript("after"));
	const tar = sshBytes(
		target,
		`${LIMACTL} shell --workdir / ${clone} /bin/sh -s`,
		collectScript(),
		600,
	);
	if (tar.status !== 0 || tar.stdout.length === 0)
		throw new Error(`collection exited ${tar.status}`);
	const runDir = join(work, params.runId);
	mkdirSync(runDir, { recursive: true });
	writeFileSync(join(runDir, "out.tgz"), tar.stdout);
	// Local scratch only: `--recollect` re-parses the raw output with these names.
	writeFileSync(join(runDir, "names.json"), JSON.stringify(names));
	const unpack = spawnSync("tar", [
		"-xzf",
		join(runDir, "out.tgz"),
		"-C",
		runDir,
	]);
	if (unpack.status !== 0) throw new Error("collection did not unpack");
	steps.push({
		name: "collect",
		seconds: tar.seconds,
		markers: { bytes: String(tar.stdout.length) },
	});
	return {
		names,
		launch,
		outDir: join(runDir, "out"),
		fixture,
		install: installed,
	};
}

export function preflight(
	target: string,
	baseline: string,
	clone: string,
): Record<string, number> {
	const host = hostMeasure(target);
	if (host.disk_free_gib < HOST_DISK_FLOOR_GIB + 5)
		throw new Error(`host disk ${host.disk_free_gib} GiB is near the floor`);
	if (host.pressure_level >= PRESSURE_CRITICAL)
		throw new Error("host memory pressure is critical");
	if (instanceStatus(target, baseline) !== "Stopped")
		throw new Error(`baseline ${baseline} is not a stopped instance`);
	if (instanceStatus(target, clone) !== null)
		throw new Error(`clone ${clone} already exists`);
	return { ...host };
}

function cleanup(target: string, clone: string): Record<string, unknown> {
	const out: Record<string, unknown> = {};
	try {
		out.stop_seconds = stopGuest(target, clone);
	} catch (error) {
		out.stop_error = String(error);
	}
	const del = ssh(
		target,
		`${LIMACTL} delete --tty=false --force ${clone}`,
		undefined,
		180,
	);
	out.deleted = del.status === 0 && instanceStatus(target, clone) === null;
	out.host_after = hostMeasure(target);
	return out;
}

/** The fixture part of the record: the pushed fixture must equal the committed manifest. */
function fixtureProofOf(
	params: RunParams,
	result: ReturnType<typeof guestPart>,
): Record<string, unknown> {
	if (params.fixture === "fresh") return { ...result.fixture };
	const match = fixtureMatch(
		readFileSync(join(result.outDir, "fixture-normalized.txt"), "utf8"),
		committedManifest(params.fixture as HomeVariant),
	);
	if (match.mismatches.length > 0) {
		throw new Error(
			`pushed fixture differs from the committed manifest: ${match.mismatches.join(", ")}`,
		);
	}
	return { ...result.fixture, files_matching_committed_manifest: match.files };
}

/** Clone, run and always stop and delete the clone; exits on a failed step. */
function executeRun(
	target: string,
	baseline: string,
	clone: string,
	params: RunParams,
	work: string,
): {
	result: ReturnType<typeof guestPart>;
	boot: unknown;
	after: Record<string, unknown>;
	steps: Step[];
} {
	return executeIn(target, baseline, clone, params.runId, (steps) =>
		guestPart({ target, clone, params, work, steps }),
	);
}

/** Clone the baseline, boot it, run `part`, then always stop and delete the clone. */
export function executeIn<T>(
	target: string,
	baseline: string,
	clone: string,
	runId: string,
	part: (steps: Step[]) => T,
): { result: T; boot: unknown; after: Record<string, unknown>; steps: Step[] } {
	const cloned = ssh(
		target,
		`${LIMACTL} clone --tty=false ${baseline} ${clone}`,
		undefined,
		300,
	);
	if (cloned.status !== 0)
		throw new Error(`limactl clone exited ${cloned.status}`);
	const steps: Step[] = [
		{ name: "clone", seconds: cloned.seconds, markers: {} },
	];
	let result: T | null = null;
	let boot: unknown = null;
	let failure: string | null = null;
	try {
		boot = bootGuest(target, clone);
		result = part(steps);
	} catch (error) {
		failure = error instanceof Error ? error.message : String(error);
	}
	const after = cleanup(target, clone);
	if (failure || !result) {
		console.error(
			`FAIL|guest-run|run=${runId} last_finished_step=${steps.at(-1)?.name ?? "none"} ${failure}`,
		);
		process.exit(1);
	}
	return { result, boot, after, steps };
}

export const PROBES_DIR = "rebuild/guest/probes";

/**
 * Refuse a probe whose dialog was already up, whose command ran past its
 * limit, or, for a checkout CLI, that did not finish with a workspace
 * identity; return whether the dialog appeared.
 */
function checkProbed(
	probed: Map<string, string>,
	checkout: boolean,
): "yes" | "no" {
	if (probed.get("installer_before") !== "no")
		throw new Error("the dialog was up before the probe");
	if (probed.get("probe_exit") === String(128 + 14))
		throw new Error(
			`the probe command ran past ${PROBE_COMMAND_LIMIT_SECONDS} s; last traced steps: ${probed.get("probe_trace_tail") ?? "none"}`,
		);
	if (
		checkout &&
		(probed.get("probe_exit") !== "0" || probed.get("probe_identity") !== "1")
	)
		throw new Error(
			`the checkout's detect did not finish with a workspace identity: exit ${probed.get("probe_exit")}, identity lines ${probed.get("probe_identity")}`,
		);
	const seen = probed.get("installer_seen");
	if (seen !== "yes" && seen !== "no")
		throw new Error("the probe printed no installer result");
	return seen;
}

/**
 * The developer-tools probe: in a fresh clone with the reference installed
 * and never launched, run one fixed command (`PROBES`) and record whether
 * the install dialog appeared. One probe per clone, because the dialog stays.
 */
function probe(forbid: string[]): void {
	const name = argValue("--probe") ?? "";
	const runId = argValue("--run-id") ?? "";
	if (!validRunId(runId)) throw new Error("unsafe run id");
	if (name in APP_PROBES) {
		appProbe(forbid, name, runId);
		return;
	}
	if (!(name in PROBES))
		throw new Error(
			`--probe must be one of ${[...Object.keys(PROBES), ...Object.keys(APP_PROBES)].join(", ")}`,
		);
	const params = parseParams(
		(flag) =>
			({ "--run-id": runId, "--fixture": "fresh", "--sessions": "off" })[
				flag
			] ?? argValue(flag),
		[],
	);
	const target = argValue("--ssh") ?? "";
	const baseline = argValue("--baseline") ?? DEFAULT_BASELINE;
	const clone = cloneName(runId);
	requireSafe(target, baseline);
	requireSafe(target, clone);
	const work = checkWorkDir(argValue("--work"));
	const cli = CLI_PROBES.has(name) ? checkoutCli() : null;
	const trace = process.argv.includes("--trace");
	const hostBefore = preflight(target, baseline, clone);
	const { result, boot, after, steps } = executeIn(
		target,
		baseline,
		clone,
		runId,
		(s) => {
			const ctx = { target, clone, params, work, steps: s };
			const id = step(s, target, clone, "identify", identifyScript());
			step(s, target, clone, "tools", toolsScript());
			const installed = install(ctx);
			if (cli) {
				const tools = step(
					s,
					target,
					clone,
					"system-tools",
					systemToolsScript(),
				);
				if (
					!tools.get("find_sha256") ||
					tools.get("find_sha256") === tools.get("git_sha256")
				)
					throw new Error(
						"/usr/bin/find in the guest is missing or is the shim",
					);
				push(target, clone, cli.archive, "cli.tgz");
				step(
					s,
					target,
					clone,
					"cli",
					cliExtractScript(cli.record.archive_sha256, cli.record.files),
				);
			}
			const probed = step(
				s,
				target,
				clone,
				"probe",
				probeScript(name, 20, trace),
			);
			return {
				user: id.get("user") ?? "",
				host: id.get("host") ?? "",
				installed,
				probed,
			};
		},
	);
	const seen = checkProbed(result.probed, cli !== null);
	const record = canonicalJson({
		app: {
			sha256: params.app.sha256,
			version: params.app.version,
			gatekeeper: result.installed.get("gatekeeper"),
		},
		boot,
		cleanup: after,
		...(cli ? { cli: cli.record } : {}),
		command: PROBES[name],
		evidence: "executed",
		generator: "scripts/rebuild/28-guest-run.ts --probe",
		host_before: hostBefore,
		id: runId,
		installer_seen: seen === "yes",
		installer_seen_seconds:
			seen === "yes"
				? Number(result.probed.get("installer_seen_seconds"))
				: null,
		probe: name,
		probe_exit: Number(result.probed.get("probe_exit")),
		probe_exports: Number(result.probed.get("probe_exports")),
		probe_identity: Number(result.probed.get("probe_identity")),
		steps,
		traced: trace,
		watch_seconds: 20,
	});
	const findings = privateTokenFindings(record, {
		privacy: machinePrivacyContext(),
		forbid: [...forbid, result.user, result.host].filter(Boolean),
	});
	if (findings.length > 0)
		throw new Error(
			`probe record privacy findings: ${findings.map((f) => f.problem).join(", ")}`,
		);
	writeChecked(`${PROBES_DIR}/${runId}.json`, record);
	console.log(
		`RAN|guest-run|probe=${name} run=${runId} installer_seen=${seen} deleted=${after.deleted}`,
	);
}

/**
 * Refuse an app probe whose watch cannot answer the question; return whether
 * the dialog appeared. With `strict` false (a built app that has never run
 * anywhere) an app that never started, died or reached no prompt is
 * recorded instead of refused, and the fix proof judges the record.
 */
export function checkAppProbed(
	watched: Map<string, string>,
	spec: AppProbe,
	strict = true,
): "yes" | "no" {
	if (watched.get("installer_before") !== "no")
		throw new Error("the dialog was up before the launch");
	if (!(Number(watched.get("poll_samples")) > 0))
		throw new Error("the process poll recorded no sample");
	const started = watched.get("app_pid_recorded") === "yes";
	if (
		(strict || started) &&
		watched.get("app_executable") !== `${APP_PATH}/Contents/MacOS/yen`
	)
		throw new Error("the recorded pid is not the installed app");
	const seen = watched.get("installer_seen");
	if (seen !== "yes" && seen !== "no")
		throw new Error("the watch printed no installer result");
	if (!strict) return seen;
	if (watched.get("app_alive_at_end") !== "yes")
		throw new Error("the app did not run for the whole watch");
	if (watched.get("prompt_folders") !== `${spec.folder},`)
		throw new Error(
			`the pane's prompts were not all in the ${spec.folder} folder: ${watched.get("prompt_folders") || "none"}`,
		);
	if (!(Number(watched.get("cli_calls")) > 0))
		throw new Error("the first prompt never called the checkout's CLI");
	return seen;
}

/** The shim sightings of an app watch, in order. */
export function triggersOf(watched: Map<string, string>): string[] {
	const count = Number(watched.get("triggers"));
	if (!Number.isInteger(count) || count < 0)
		throw new Error("the watch printed no trigger count");
	return Array.from({ length: count }, (_, i) => {
		const line = watched.get(`trigger_${i + 1}`);
		if (!line) throw new Error(`trigger ${i + 1} missing`);
		return line;
	});
}

/** The developer-tools install requests the unified log names, in order. */
export function installRequestsOf(watched: Map<string, string>): string[] {
	const count = Number(watched.get("xcselect_requests"));
	if (!Number.isInteger(count) || count < 0)
		throw new Error("the watch printed no install request count");
	return Array.from({ length: count }, (_, i) => {
		const line = watched.get(`xcselect_${i + 1}`);
		if (!line) throw new Error(`install request ${i + 1} missing`);
		return line;
	});
}

/** Copy one file of the clone's RUN_DIR to local scratch (never committed). */
export function pullScratch(
	target: string,
	clone: string,
	name: string,
	dest: string,
): void {
	if (!/^[a-z.-]+$/.test(name)) throw new Error("unsafe pull name");
	const result = sshBytes(
		target,
		`${LIMACTL} shell --workdir / ${clone} /bin/cat ${RUN_DIR}/${name}`,
		undefined,
		300,
	);
	if (result.status === 0) writeFileSync(dest, result.stdout);
}

/** Push the packed built app into the clone and install it (`installBuiltScript`). */
function installBuilt(ctx: Context, built: BuiltBundle): Map<string, string> {
	const { target, clone, steps } = ctx;
	push(target, clone, built.archive, "app.tgz");
	const kv = step(
		steps,
		target,
		clone,
		"install",
		installBuiltScript(RUN_DIR, APP_PATH, built.record.archive_sha256),
	);
	checkBuiltInstall(kv, built.record);
	return kv;
}

/** The record's `app` block: what was installed and how the app ran. */
function appFields(
	installed: Map<string, string>,
	w: Map<string, string>,
	params: RunParams,
	built: BuiltBundle | null,
): Record<string, unknown> {
	const num = (key: string) => Number(w.get(key));
	return {
		alive_at_end: w.get("app_alive_at_end"),
		descendants: num("app_descendants"),
		ended_by: w.get("ended_by"),
		gatekeeper: installed.get("gatekeeper"),
		instances: num("app_count"),
		pane_shell: w.get("pane_shell"),
		pid_recorded: w.get("app_pid_recorded"),
		sha256: built ? built.record.archive_sha256 : params.app.sha256,
		source: built ? "built" : "release",
		tree: w.get("app_tree"),
		version: built ? installed.get("version") : params.app.version,
		windows: num("app_windows"),
		crash_ips: num("crash_ips"),
		crash_ips_all: num("crash_ips_all"),
		crash_yencrash: num("crash_yencrash"),
		open_failed: w.get("open_failed") === "yes",
		open_stderr_lines: num("open_stderr_lines"),
		yen_log_lines: num("yen_log_lines"),
		...(built
			? {
					archive_quarantine: Number(installed.get("archive_quarantine")),
					codesign: installed.get("codesign"),
					quarantine: Number(installed.get("app_quarantine")),
					signature: installed.get("signature"),
				}
			: {}),
	};
}

/** The built bundle `--built` names, packed into the probe's scratch, or null for the release. */
function builtFromArgs(work: string): BuiltBundle | null {
	const folder = argValue("--built");
	if (folder === undefined) return null;
	if (folder.endsWith(".tar"))
		return builtFromTar(REPO_ROOT, folder, join(work, "built"));
	return builtBundle(REPO_ROOT, checkWorkDir(folder), join(work, "built"));
}

/**
 * The app probe: in a fresh clone, install the reference (or with `--built`
 * the tracked host bundle), unpack the checkout's CLI beside it, prepare the
 * home (`appHomeScript`), launch the app with one pane and watch for the
 * developer-tools dialog for APP_PROBE_WATCH_SECONDS (`appWatchScript`). The
 * poll and the related log lines go to `<work>/<run-id>/` for review; the
 * record keeps only names.
 */
function appProbe(forbid: string[], name: string, runId: string): void {
	const spec = APP_PROBES[name] as AppProbe;
	const params = parseParams(
		(flag) =>
			({ "--run-id": runId, "--fixture": "fresh", "--sessions": "off" })[
				flag
			] ?? argValue(flag),
		[],
	);
	const target = argValue("--ssh") ?? "";
	const baseline = argValue("--baseline") ?? DEFAULT_BASELINE;
	const clone = cloneName(runId);
	requireSafe(target, baseline);
	requireSafe(target, clone);
	const work = checkWorkDir(argValue("--work"));
	const built = builtFromArgs(work);
	const cli = checkoutCli();
	const hostBefore = preflight(target, baseline, clone);
	const scratch = join(work, runId);
	mkdirSync(scratch, { recursive: true });
	const { result, boot, after, steps } = executeIn(
		target,
		baseline,
		clone,
		runId,
		(s) => {
			const ctx = { target, clone, params, work, steps: s };
			const id = step(s, target, clone, "identify", identifyScript());
			step(s, target, clone, "tools", toolsScript());
			const installed = built ? installBuilt(ctx, built) : install(ctx);
			const tools = step(s, target, clone, "system-tools", systemToolsScript());
			push(target, clone, cli.archive, "cli.tgz");
			step(
				s,
				target,
				clone,
				"cli",
				cliExtractScript(cli.record.archive_sha256, cli.record.files),
			);
			const home = step(s, target, clone, "app-home", appHomeScript(name));
			const watched = step(
				s,
				target,
				clone,
				"app-watch",
				appWatchScript(APP_PROBE_WATCH_SECONDS, built === null),
				APP_PROBE_WATCH_SECONDS + 240,
			);
			for (const file of ["app-poll.txt", "app-log.txt", "app-yen-log.txt"])
				pullScratch(target, clone, file, join(scratch, file));
			if (spec.replies)
				pullScratch(target, clone, "replies.txt", join(scratch, "replies.txt"));
			return {
				user: id.get("user") ?? "",
				host: id.get("host") ?? "",
				installed,
				home,
				tools,
				watched,
			};
		},
	);
	const seen = checkAppProbed(result.watched, spec, built === null);
	const w = result.watched;
	const shell = spec.shell ? shellFactsOf(w, result.home, spec) : null;
	const repliesFile = join(scratch, "replies.txt");
	const replies = spec.replies
		? repliesFactsOf(
				w,
				result.home,
				spec,
				existsSync(repliesFile) ? readFileSync(repliesFile, "latin1") : null,
			)
		: null;
	const record = canonicalJson({
		app: appFields(result.installed, w, params, built),
		boot,
		...(built ? { built: built.record } : {}),
		cleanup: after,
		cli: cli.record,
		cli_calls: Number(w.get("cli_calls")),
		command: appProbeCommand(name, built ? "built" : "release"),
		evidence: "executed",
		generator: "scripts/rebuild/28-guest-run.ts --probe",
		host_before: hostBefore,
		id: runId,
		install_requests: installRequestsOf(w),
		install_requests_from_app: Number(w.get("xcselect_from_app")),
		installer_seen: seen === "yes",
		installer_seen_seconds:
			seen === "yes" ? Number(w.get("installer_seen_seconds")) : null,
		pane_folder: spec.folder,
		probe: name,
		probe_exit: 0,
		prompts: Number(w.get("prompts")),
		...(shell ?? {}),
		...(replies ?? {}),
		ui: uiFactsOf(w),
		shim_count: Number(result.tools.get("shim_count")),
		shim_sightings: triggersOf(w),
		sidebar: {
			mode: result.home.get("sidebar_mode") ?? null,
			probe: spec.sidebar,
		},
		steps,
		unified_log_lines: Number(w.get("log_lines")),
		watch_seconds: APP_PROBE_WATCH_SECONDS,
	});
	const findings = privateTokenFindings(
		privacyText(record, replies?.replies.outcomes),
		{
			privacy: machinePrivacyContext(),
			forbid: [...forbid, result.user, result.host].filter(Boolean),
		},
	);
	if (findings.length > 0)
		throw new Error(
			`probe record privacy findings: ${findings.map((f) => f.problem).join(", ")}`,
		);
	writeChecked(`${PROBES_DIR}/${runId}.json`, record);
	console.log(
		`RAN|guest-run|probe=${name} run=${runId} app=${built ? `built:${built.record.commit}` : "release"} alive=${w.get("app_alive_at_end")} pane_shell=${w.get("pane_shell")} installer_seen=${seen} sightings=${triggersOf(w).length} requests=${installRequestsOf(w).length} from_app=${w.get("xcselect_from_app")} deleted=${after.deleted}`,
	);
}

/** The launch time the poller recorded in a run's raw output. */
function launchEpochOf(outDir: string): number {
	const epoch = Number(
		readFileSync(join(outDir, "poll.txt"), "utf8").match(
			/^@ (\d+(?:\.\d+)?)/m,
		)?.[1] ?? 0,
	);
	if (!(epoch > 0)) throw new Error("the poller recorded no launch time");
	return epoch;
}

/** Refuse a record that names the guest or the guest host; keep it in scratch for review. */
function writeRecord(
	runId: string,
	record: string,
	forbid: string[],
	work: string,
): void {
	const findings = privateTokenFindings(record, {
		privacy: machinePrivacyContext(),
		forbid: forbid.filter(Boolean),
	});
	if (findings.length > 0) {
		console.error(
			`FAIL|guest-run|run=${runId} privacy findings: ${findings.map((f) => f.problem).join(", ")}`,
		);
		writeFileSync(join(work, `${runId}.rejected.json`), record);
		process.exit(1);
	}
	writeChecked(`${RUNS_DIR}/${runId}.json`, record);
}

/**
 * Re-parse a finished run's raw output (`<work>/<run-id>/out`) into its
 * committed record, after a parser fix; the guest part is not repeated.
 */
function recollect(runId: string, work: string, forbid: string[]): void {
	if (!validRunId(runId)) throw new Error("unsafe run id");
	const runDir = join(work, runId);
	const names = JSON.parse(
		readFileSync(join(runDir, "names.json"), "utf8"),
	) as GuestNames;
	const outDir = join(runDir, "out");
	const committed = JSON.parse(
		readFileSync(join(REPO_ROOT, RUNS_DIR, `${runId}.json`), "utf8"),
	) as Record<string, unknown>;
	const collected = collect(outDir, names, launchEpochOf(outDir));
	const manifest = rawManifest(outDir);
	if (canonicalJson(manifest) !== canonicalJson(committed.raw_manifest))
		throw new Error(
			"the raw output differs from the one the record was made from",
		);
	const record = canonicalJson({ ...committed, collected });
	writeRecord(runId, record, [...forbid, names.user, names.host], work);
	console.log(
		`RAN|guest-run|recollect run=${runId} files=${collected.files.length} prefs=${collected.prefs.length} keychain=${collected.keychain_added.length}`,
	);
}

function main(): void {
	const forbid = forbidFromArgs();
	if (forbid.length === 0)
		throw new Error("--forbid <guest-host user>,<guest-host name> is required");
	// Every other mode installs the release and would ignore the flag. The
	// shell probes back the release's capture and the reply probes record the
	// release's answers, so they refuse a work folder; the candidate's tar
	// is accepted, because its record names the candidate (`built.candidate`).
	const candidateTar = (argValue("--built") ?? "").endsWith(".tar");
	const builtProbes = Object.keys(APP_PROBES).filter(
		(n) => (!APP_PROBES[n]?.shell && !APP_PROBES[n]?.replies) || candidateTar,
	);
	if (
		argValue("--built") !== undefined &&
		!builtProbes.includes(argValue("--probe") ?? "")
	)
		throw new Error(
			`--built applies to an app probe only: ${builtProbes.join(", ")}`,
		);
	if (argValue("--probe")) {
		probe(forbid);
		return;
	}
	if (process.argv.includes("--recollect")) {
		recollect(
			argValue("--run-id") ?? "",
			checkWorkDir(argValue("--work")),
			forbid,
		);
		return;
	}
	const target = argValue("--ssh") ?? "";
	const baseline = argValue("--baseline") ?? DEFAULT_BASELINE;
	const params = parseParams(argValue, multiArg("--config"));
	const clone = cloneName(params.runId);
	requireSafe(target, baseline);
	requireSafe(target, clone);
	const work = checkWorkDir(argValue("--work"));
	const hostBefore = preflight(target, baseline, clone);
	const { result, boot, after, steps } = executeRun(
		target,
		baseline,
		clone,
		params,
		work,
	);
	const collected = collect(
		result.outDir,
		result.names,
		launchEpochOf(result.outDir),
	);
	if (collected.files.length === 0)
		throw new Error("the run changed no file: the collection is empty");
	const fixtureProof = fixtureProofOf(params, result);
	const record = canonicalJson({
		app: {
			bundle_id: result.install.get("bundle_id"),
			ended_by: result.launch.get("ended_by"),
			executable: result.launch.get("app_executable"),
			gatekeeper: result.install.get("gatekeeper"),
			instances: Number(result.launch.get("app_count")),
			pid_recorded: result.launch.get("app_pid_recorded") === "yes",
			source: params.app.kind === "url" ? params.app.source : "pushed DMG",
			sha256: params.app.sha256,
			started_seconds: Number(result.launch.get("app_started_seconds")),
			version: result.launch.get("app_version"),
		},
		boot,
		cleanup: after,
		collected,
		evidence: "executed",
		fixture: fixtureProof,
		generator: "scripts/rebuild/28-guest-run.ts",
		host_before: hostBefore,
		id: params.runId,
		parameters: {
			config: params.config,
			control_seconds: params.controlSeconds,
			fixture: params.fixture,
			persistent_sessions: params.sessions,
			wait_seconds: params.waitSeconds,
		},
		raw_manifest: rawManifest(result.outDir),
		steps,
	});
	writeRecord(
		params.runId,
		record,
		[...forbid, result.names.user, result.names.host],
		work,
	);
	console.log(
		`RAN|guest-run|run=${params.runId} fixture=${params.fixture} sessions=${params.sessions ? "on" : "off"} files=${collected.files.length} prefs=${collected.prefs.length} keychain=${collected.keychain_added.length} deleted=${after.deleted}`,
	);
}

if (import.meta.main) main();
