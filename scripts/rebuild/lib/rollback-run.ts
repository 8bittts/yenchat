// Run the offline rebuild (`07-rollback-archive.ts --build`). The outer process
// verifies the archive, lists the operator's caches and shows that each fetch
// works outside the profile; then it starts the builder itself under
// sandbox-exec, so every process of the build inherits the profile. The inner
// process proves the denial first and builds only after that.

import { spawnSync } from "node:child_process";
import {
	closeSync,
	existsSync,
	mkdirSync,
	openSync,
	readdirSync,
	readFileSync,
	realpathSync,
	writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { canonicalJson, sha256 } from "../../lib/rebuild-data";
import {
	checkToolchain,
	DEVIATIONS,
	type IsolationRow,
	isolationFailures,
	isolationRows,
	listAll,
	rootSpellings,
	toolchainFacts,
} from "../24-clean-root";
import { unregisterUnder } from "./app-registration";
import {
	createRoot,
	ENV_NAMES,
	layoutOf,
	recordableLocations,
	removeRoot,
	rootEnv,
	rootIn,
	rootLocationFindings,
	type ToolLocations,
	watchedLocations,
} from "./build-root";
import { DISK_FLOOR_KB, diskFreeKb, type StepRecord } from "./build-steps";
import { type Unregister, unregisterAfter } from "./build-unregister";
import { canonicalCheckout } from "./candidate-root-build";
import { writeOrCheck } from "./exit-data";
import { argValue, mustRun, REPO_ROOT } from "./host";
import {
	archiveFindings,
	scanArchive,
	toolchainPath,
} from "./rollback-archive";
import {
	type CacheFacts,
	offlineShim,
	rollbackSteps,
	XCODE_SHIM_ARGS,
} from "./rollback-build";
import {
	archivePins,
	committedManifest,
	probeUrl,
	referenceFacts,
	SPARKLE,
} from "./rollback-pins";
import { ROOT_RECORD, type RootRecord } from "./rollback-record";
import {
	FETCHES,
	type FetchControl,
	fetchFindings,
	fetchReason,
	type HiddenControl,
	hiddenFindings,
	labelPaths,
	profileText,
} from "./rollback-sandbox";

const SCRIPT = "scripts/rebuild/07-rollback-archive.ts";
const DISK_MARGIN_KB = 6 * 1024 * 1024;

export const OFFLINE_DEVIATIONS = [
	...DEVIATIONS,
	`xcodebuild gets ${XCODE_SHIM_ARGS.join(", ")}: macOS refuses a sandbox inside another, so the ones Xcode puts around package manifests, package plug-ins, script phases and Swift macros cannot start; the outer profile covers those processes.`,
	"git in the root's home reads the Sparkle URL from the packed repository (insteadOf), and the binary artifact is in the root's Swift package cache, where SwiftPM checks the checksum the package declares.",
	"The Zig installation is the archived one, unpacked in the work folder.",
];

export function needArg(flag: string): string {
	const v = argValue(flag);
	if (!v) throw new Error(`${flag} is required`);
	return v;
}

/** Verify the archive against the committed manifest before anything else happens. */
export function requireArchive(dir: string): string {
	const archive = realpathSync(dir);
	const { manifest, text } = committedManifest();
	const findings = archiveFindings(manifest, text, scanArchive(archive));
	if (findings.length > 0) throw new Error(`archive: ${findings.join("; ")}`);
	return archive;
}

// ---------------------------------------------------------------- controls

type FetchName = (typeof FETCHES)[number];

/** Each fetch with its own empty home and caches under `dir`, so only the network can answer it. */
function runFetches(
	dir: string,
	zig: string,
): Record<FetchName, { exit: number | null; reason: string }> {
	const at = (name: string) => join(dir, name);
	mkdirSync(at("package/Sources/Probe"), { recursive: true });
	mkdirSync(at("home"), { recursive: true });
	writeFileSync(at("package/Sources/Probe/main.swift"), "print(1)\n");
	writeFileSync(
		at("package/Package.swift"),
		`// swift-tools-version:5.9\nimport PackageDescription\nlet package = Package(name: "Probe", platforms: [.macOS(.v13)], dependencies: [.package(url: "${SPARKLE.repository}", exact: "${SPARKLE.version}")], targets: [.executableTarget(name: "Probe", dependencies: [.product(name: "Sparkle", package: "Sparkle")])])\n`,
	);
	const url = probeUrl(referenceFacts());
	const commands: Record<FetchName, [string, string[]]> = {
		curl: ["/usr/bin/curl", ["-fsSL", "-o", "/dev/null", url]],
		"swift-package": [
			"/usr/bin/swift",
			[
				"package",
				"--disable-sandbox",
				"--disable-dependency-cache",
				"--package-path",
				at("package"),
				"--cache-path",
				at("swift-cache"),
				"--config-path",
				at("swift-config"),
				"--security-path",
				at("swift-security"),
				"--scratch-path",
				at("swift-build"),
				"resolve",
			],
		],
		"zig-fetch": [
			join(zig, "zig"),
			["fetch", "--cache-dir", at("zig-local"), url],
		],
	};
	const run = (name: FetchName) => {
		const [cmd, args] = commands[name];
		const r = spawnSync(cmd, args, {
			cwd: dir,
			encoding: "utf8",
			env: {
				NODE_ENV: "production",
				HOME: at("home"),
				CFFIXED_USER_HOME: at("home"),
				TMPDIR: `${at("home")}/`,
				PATH: "/usr/bin:/bin:/usr/sbin:/sbin",
				ZIG_GLOBAL_CACHE_DIR: at("zig-global"),
			},
		});
		if (r.error) throw r.error;
		return {
			exit: r.status,
			reason: fetchReason(`${r.stdout ?? ""}${r.stderr ?? ""}`),
		};
	};
	return {
		curl: run("curl"),
		"swift-package": run("swift-package"),
		"zig-fetch": run("zig-fetch"),
	};
}

/** The result of listing a folder: "listed" or the error's code. */
function listing(path: string): string {
	try {
		readdirSync(path);
		return "listed";
	} catch (error) {
		return (error as NodeJS.ErrnoException).code ?? "unknown";
	}
}

// ---------------------------------------------------------------- inside the profile

/** What the outer process hands the inner one, in the work folder. */
interface Handover {
	archive: string;
	name: string;
	hidden: { label: string; path: string; outside_entries: number | null }[];
	outside: Record<FetchName, number | null>;
}

interface InnerRecord {
	caches: CacheFacts;
	fetch_controls: FetchControl[];
	hidden_controls: HiddenControl[];
	locations: ToolLocations;
	steps: StepRecord[];
	toolchain: Record<string, string>;
}

const handoverPath = (work: string) => join(work, "handover.json");
const innerPath = (root: string) => join(root, "inner.json");

/** Where the archived Zig is unpacked: beside the root, so a networked root at the same path can use the same folder. */
function zigFolder(work: string, version: string): string {
	return join(work, "toolchain", `zig-${version}`);
}

function unpackZig(work: string, archive: string, version: string): string {
	const dir = zigFolder(work, version);
	if (existsSync(dirname(dir)))
		throw new Error("the work folder already holds a toolchain folder");
	mkdirSync(dirname(dir));
	mustRun(
		"/usr/bin/tar",
		["-xJf", join(archive, toolchainPath(version)), "-C", dirname(dir)],
		{ cwd: work },
	);
	const found = mustRun(join(dir, "zig"), ["version"], { cwd: work }).trim();
	if (found !== version) throw new Error(`the archived Zig reports ${found}`);
	return dir;
}

/** Prove the profile from inside it; a control that does not fail for its reason stops the build. */
function proveProfile(
	work: string,
	root: string,
	zig: string,
	given: Handover,
): { fetch: FetchControl[]; hidden: HiddenControl[] } {
	const inside = runFetches(join(root, "fetch-controls"), zig);
	const fetch = FETCHES.map((name) => ({
		name,
		inside_exit: inside[name].exit,
		inside_reason: inside[name].reason,
		outside_exit: given.outside[name],
	}));
	const hidden = given.hidden.map((h) => ({
		label: h.label,
		inside: listing(h.path),
		outside_entries: h.outside_entries,
	}));
	const findings = [...fetchFindings(fetch), ...hiddenFindings(hidden)];
	if (listing(work) !== "listed") findings.push("the work folder is hidden");
	if (findings.length > 0) throw new Error(`profile: ${findings.join("; ")}`);
	return { fetch, hidden };
}

/** The builder as it runs under sandbox-exec; only the outer process starts it. */
export function insideMode(): void {
	const work = needArg("--work");
	const given = JSON.parse(
		readFileSync(handoverPath(work), "utf8"),
	) as Handover;
	const pins = archivePins();
	const layout = layoutOf(rootIn(work, given.name));
	const zig = unpackZig(work, given.archive, pins.declared.toolchain.zig);
	const controls = proveProfile(work, layout.root, zig, given);
	const env = rootEnv(layout, zig);
	writeFileSync(join(layout.shim, "xcodebuild"), offlineShim(layout), {
		mode: 0o755,
	});
	const toolchain = toolchainFacts(env);
	checkToolchain(toolchain, pins.declared);
	const steps: StepRecord[] = [];
	const { caches, locations } = rollbackSteps({
		layout,
		env,
		declared: pins.declared,
		archive: given.archive,
		sparkle: {
			revision: pins.sparkle.revision,
			version: pins.sparkle.version,
			url: SPARKLE.repository,
			artifact: SPARKLE.artifact,
		},
		zigPackages: pins.zigPackages,
		steps,
	});
	const record: InnerRecord = {
		caches,
		fetch_controls: controls.fetch,
		hidden_controls: controls.hidden,
		locations,
		steps,
		toolchain,
	};
	writeFileSync(innerPath(layout.root), JSON.stringify(record));
	console.log(`RAN|rollback-inside|steps=${steps.length}`);
}

// ---------------------------------------------------------------- outside the profile

/** Start the builder under the profile with its output in a log; a missing receipt fails. */
function runInside(work: string, profile: string): void {
	const log = join(work, "inside.log");
	const fd = openSync(log, "w");
	const r = spawnSync(
		"/usr/bin/sandbox-exec",
		[
			"-f",
			profile,
			process.execPath,
			join(REPO_ROOT, SCRIPT),
			"--inside",
			"--work",
			work,
		],
		{
			cwd: work,
			env: {
				NODE_ENV: "production",
				HOME: work,
				TMPDIR: `${work}/`,
				PATH: "/usr/bin:/bin:/usr/sbin:/sbin",
				LANG: "en_US.UTF-8",
			},
			stdio: ["ignore", fd, fd],
		},
	);
	closeSync(fd);
	const text = readFileSync(log, "utf8");
	if (r.error) throw r.error;
	if (r.status !== 0 || !/^RAN\|rollback-inside\|/m.test(text))
		throw new Error(
			`the build under the profile exited ${r.status}: ${text.trim().split("\n").at(-1) ?? ""}`,
		);
}

/** Build under the profile; the LaunchServices records under the root go on every exit path. */
export function buildUnderProfile(
	root: string,
	steps: () => void,
	unregister: Unregister = unregisterUnder,
): string {
	return unregisterAfter(root, steps, unregister).field;
}

function prepare(archive: string): {
	work: string;
	name: string;
	root: string;
} {
	const work = realpathSync(needArg("--work"));
	const name = needArg("--name");
	const where = rootLocationFindings(rootIn(work, name), [
		{ label: "the worktree", path: REPO_ROOT },
		{ label: "the canonical checkout", path: canonicalCheckout() },
		{ label: "the home folder", path: homedir() },
		{ label: "the archive", path: archive },
	]);
	if (where.length > 0) throw new Error(where.join("; "));
	const free = diskFreeKb(work);
	if (free < DISK_FLOOR_KB + DISK_MARGIN_KB)
		throw new Error(
			`host disk: ${Math.round(free / 1048576)} GiB free; a root needs the 10 GiB floor plus 6 GiB`,
		);
	const root = createRoot(work, name);
	mkdirSync(layoutOf(root).logs, { recursive: true });
	return { work, name, root };
}

/** The same fetches outside the profile, with the installed Zig; each must work. */
function outsideFetches(work: string): Record<FetchName, number | null> {
	const zig = dirname(mustRun("/bin/sh", ["-c", "command -v zig"]).trim());
	const dir = join(work, "fetch-outside");
	const r = runFetches(dir, zig);
	return {
		curl: r.curl.exit,
		"swift-package": r["swift-package"].exit,
		"zig-fetch": r["zig-fetch"].exit,
	};
}

export function buildMode(): void {
	const archive = requireArchive(needArg("--archive"));
	const { text } = committedManifest();
	const { work, name, root } = prepare(archive);
	const userCache = mustRun("/usr/bin/getconf", [
		"DARWIN_USER_CACHE_DIR",
	]).trim();
	const watched = watchedLocations(canonicalCheckout(), REPO_ROOT, userCache);
	const started = Date.now();
	const before = listAll(watched);
	const hiddenRoots = [homedir(), "/private/tmp", "/Users/Shared"];
	const hidden = watched
		.filter((w) => hiddenRoots.some((h) => w.path.startsWith(`${h}/`)))
		.map((w) => ({
			label: w.label,
			path: w.path,
			outside_entries: before.get(w.label)?.size ?? null,
		}));
	const given: Handover = {
		archive,
		name,
		hidden,
		outside: outsideFetches(work),
	};
	writeFileSync(handoverPath(work), JSON.stringify(given));
	const readable = [
		archive,
		join(REPO_ROOT, "scripts"),
		join(REPO_ROOT, "rebuild"),
		join(REPO_ROOT, "package.json"),
		join(REPO_ROOT, "tsconfig.json"),
		dirname(process.execPath),
	];
	const profile = profileText({
		hidden: hiddenRoots,
		readable,
		listable: [REPO_ROOT],
		work,
	});
	const profilePath = join(work, "rollback.sb");
	writeFileSync(profilePath, profile);
	const freeBefore = diskFreeKb(work);
	const unregistered = buildUnderProfile(root, () =>
		runInside(work, profilePath),
	);
	const isolation: IsolationRow[] = isolationRows(
		watched,
		before,
		listAll(watched),
		{ ms: started, needles: rootSpellings(root) },
	);
	const failures = isolationFailures(isolation);
	if (failures.length > 0) throw new Error(failures.join("; "));
	const inner = JSON.parse(
		readFileSync(innerPath(root), "utf8"),
	) as InnerRecord;
	const rootKb = Number(
		mustRun("/usr/bin/du", ["-sk", root]).trim().split(/\s+/)[0],
	);
	const record: RootRecord = {
		archive_sha256: sha256(text),
		caches: inner.caches,
		declared_inputs_sha256: sha256(canonicalJson(archivePins().declared)),
		deviations: OFFLINE_DEVIATIONS,
		disk: {
			free_after_kb: diskFreeKb(work),
			free_before_kb: freeBefore,
			root_kb: rootKb,
		},
		env_names: [...ENV_NAMES],
		evidence: "executed",
		fetch_controls: inner.fetch_controls,
		hidden_controls: inner.hidden_controls,
		isolation,
		profile: labelPaths(profile, {
			[work]: "<work>",
			[archive]: "<archive>",
			[REPO_ROOT]: "<checkout>",
			[dirname(process.execPath)]: "<bun>",
			[homedir()]: "<operator home>",
		}),
		steps: inner.steps,
		tool_locations: recordableLocations(inner.locations, root),
		toolchain: inner.toolchain,
		unregistered,
	};
	writeOrCheck(REPO_ROOT, [[ROOT_RECORD, canonicalJson(record)]], false);
	console.log(
		`RAN|rollback-build|name=${name} steps=${inner.steps.length} fetches_denied=${inner.fetch_controls.length} hidden=${inner.hidden_controls.length} root_kb=${rootKb} ${unregistered} out=${ROOT_RECORD}`,
	);
}

/** Remove a root this builder created, after its LaunchServices records. */
export function removeMode(): void {
	const work = realpathSync(needArg("--work"));
	const name = needArg("--name");
	const root = rootIn(work, name);
	const removed = unregisterUnder(root).length;
	removeRoot(work, name, root);
	console.log(
		`RAN|rollback-remove|name=${name} unregistered=${removed} remaining=0 free_kb=${diskFreeKb(work)}`,
	);
}
