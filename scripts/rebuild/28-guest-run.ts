// The steps every guest run shares: clone the stopped guest baseline, boot the
// clone, run numbered steps in it over SSH, push files and the checkout's CLI,
// install the pinned 1.313 release from its verified DMG, and always stop and
// delete the clone. Every step prints a marker; a missing marker fails the run.
// The runs that import it name their own app and write their own records.

import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { sha256 } from "../lib/rebuild-data";
import { blockSwift } from "./62-fixture-home";
import { bootGuest, instanceStatus, stopGuest } from "./lib/guest-boot";
import { type builtFromTar, checkBuiltInstall } from "./lib/guest-built";
import {
	HOST_DISK_FLOOR_GIB,
	hostMeasure,
	inGuest,
	keyValues,
	LIMACTL,
	PRESSURE_CRITICAL,
	ssh,
	sshBytes,
	validInstanceName,
} from "./lib/guest-remote";
import {
	fixtureScript,
	installFromUrlScript,
	installPushedScript,
	RUN_DIR,
} from "./lib/guest-run";
import { stageCandidateScript, stageReleaseScript } from "./lib/guest-survival";
import type { Pins } from "./lib/guest-survival-check";
import { REPO_ROOT } from "./lib/host";
import { watchSignals } from "./lib/interrupt";
import { buildFixture } from "./lib/upgrade-fixture";

export const FIXTURES = ["fresh", "current"] as const;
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
		throw new Error("--fixture must be fresh or current");
	const sessions = argv("--sessions");
	if (sessions !== "on" && sessions !== "off")
		throw new Error("--sessions must be on or off");
	const app = appFrom(argv);
	for (const line of config) {
		if (!/^[a-z-]+ = [A-Za-z0-9/._-]+$/.test(line))
			throw new Error(`unsafe --config line ${line}`);
	}
	return {
		runId,
		fixture,
		sessions: sessions === "on",
		app,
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
	let output: string;
	try {
		output = inGuest(target, clone, script, timeout);
	} catch (error) {
		throw new Error(`step ${name}: ${messageOf(error)}`);
	}
	const kv = keyValues(output);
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

function buildFixtureTar(work: string): { tar: Buffer; buildPath: string } {
	const buildPath = join(work, "fixture-current");
	buildFixture(buildPath, blockSwift(REPO_ROOT));
	const tar = spawnSync("tar", ["-czf", "-", "-C", buildPath, "."], {
		maxBuffer: 256 * 1024 * 1024,
	});
	if (tar.status !== 0 || !tar.stdout || tar.stdout.length === 0)
		throw new Error("fixture tar failed");
	return { tar: tar.stdout, buildPath };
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
	const { tar, buildPath } = buildFixtureTar(join(work, params.runId));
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
	return { variant: "current", overlay };
}

function configOnlyScript(lines: string[]): string {
	return `set -e
mkdir -p "$HOME/Library/Application Support/com.yenchat.yen"
${lines.map((l) => `printf '%s\\n' '${l}' >> "$HOME/Library/Application Support/com.yenchat.yen/config.yen"`).join("\n")}
echo "overlay_lines=${lines.length}"
echo "marker=config"
`;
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

/** The longest the harness waits for another guest on the guest host to stop. */
const IDLE_WAIT_SECONDS = 90 * 60;

/** Wait while any Lima instance on the guest host runs; one guest at a time. */
export function waitIdle(target: string): number {
	const start = Date.now();
	for (;;) {
		const list = ssh(
			target,
			`${LIMACTL} list --format '{{.Name}} {{.Status}}'`,
		);
		if (list.status !== 0)
			throw new Error(`limactl list exited ${list.status}`);
		const running = list.stdout
			.split("\n")
			.filter((l) => / Running$/.test(l.trim()));
		const waited = Math.round((Date.now() - start) / 1000);
		if (running.length === 0) return waited;
		if (waited > IDLE_WAIT_SECONDS)
			throw new Error(`another instance kept running for ${waited} s`);
		console.log(`WAIT|guest-run|running=${running.length} waited=${waited}`);
		Bun.sleepSync(60_000);
	}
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

const messageOf = (error: unknown) =>
	error instanceof Error ? error.message : String(error);

/** Stop and delete the clone; a part that fails is noted and never ends the others or the run. */
function cleanup(target: string, clone: string): Record<string, unknown> {
	const out: Record<string, unknown> = { deleted: false };
	const part = (name: string, work: () => void) => {
		try {
			work();
		} catch (error) {
			out[`${name}_error`] = messageOf(error);
		}
	};
	part("stop", () => {
		out.stop_seconds = stopGuest(target, clone);
	});
	for (let tries = 0; tries < 3 && out.deleted !== true; tries += 1)
		part("delete", () => {
			const del = ssh(
				target,
				`${LIMACTL} delete --tty=false --force ${clone}`,
				undefined,
				180,
			);
			out.deleted = del.status === 0 && instanceStatus(target, clone) === null;
		});
	part("host", () => {
		out.host_after = hostMeasure(target);
	});
	return out;
}

/**
 * Clone the baseline, boot it, run `part`, then always stop and delete the
 * clone. From here on Control-C ends the ssh command that runs, and not this
 * process, so the clone is removed after an interrupt too.
 */
export function executeIn<T>(
	target: string,
	baseline: string,
	clone: string,
	runId: string,
	part: (steps: Step[]) => T,
): { result: T; boot: unknown; after: Record<string, unknown>; steps: Step[] } {
	watchSignals();
	const steps: Step[] = [];
	let result: T | null = null;
	let boot: unknown = null;
	let failure: string | null = null;
	let ours = true;
	try {
		const cloned = ssh(
			target,
			`${LIMACTL} clone --tty=false ${baseline} ${clone}`,
			undefined,
			300,
		);
		// limactl's own words: another run made this clone after the preflight.
		ours = !cloned.stderr.includes("already exists");
		if (cloned.status !== 0)
			throw new Error(
				`limactl clone exited ${cloned.status}: ${cloned.stderr.trim().slice(-400)}`,
			);
		steps.push({ name: "clone", seconds: cloned.seconds, markers: {} });
		boot = bootGuest(target, clone);
		result = part(steps);
	} catch (error) {
		failure = messageOf(error);
	}
	const after = ours ? cleanup(target, clone) : {};
	if (ours && after.deleted !== true)
		console.error(
			`FAIL|guest-run|run=${runId} the clone ${clone} is still on the guest host: ${after.delete_error ?? "limactl delete failed"}`,
		);
	if (failure || !result) {
		console.error(
			`FAIL|guest-run|run=${runId} last_finished_step=${steps.at(-1)?.name ?? "none"} ${failure}`,
		);
		process.exit(1);
	}
	return { result, boot, after, steps };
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
	if (result.status !== 0)
		throw new Error(`pull of ${name} exited ${result.status}`);
	writeFileSync(dest, result.stdout);
}

/** Install the pinned release, keep a copy of it, and unpack the candidate beside it. */
export function stageCandidate(
	go: (name: string, script: string) => Map<string, string>,
	ctx: Context,
	built: ReturnType<typeof builtFromTar>,
	pins: Pins,
): Map<string, string> {
	install(ctx);
	const release = go("sv-stage-release", stageReleaseScript());
	if (release.get("executable_sha256") !== pins.release.executable_sha256)
		throw new Error("the installed release is not the pinned executable");
	push(ctx.target, ctx.clone, built.archive, "app.tgz");
	const candidate = go(
		"sv-stage-candidate",
		stageCandidateScript(built.record.archive_sha256),
	);
	checkBuiltInstall(candidate, built.record);
	if (candidate.get("executable_sha256") !== pins.candidate.executable_sha256)
		throw new Error("the staged candidate is not the pinned executable");
	return candidate;
}
