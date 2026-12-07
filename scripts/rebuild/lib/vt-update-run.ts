// The I/O of a library update rehearsal (`_docs/16-rebuild.md` → Library
// update rehearsal): verify a release with the pinned key, stage the yen-vt
// package against it in scratch, build and test it the way
// 93-vt-pane-run.ts does, and replay the committed streams through the release.
// Nothing here writes into the checkout.

import { spawnSync } from "node:child_process";
import {
	cpSync,
	existsSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import {
	buildRoot,
	fetchVerified,
	removeRoot,
	stagePackage,
	swift,
} from "../93-vt-pane-run";
import { download, REPO_ROOT, run } from "./host";
import { minisignVerify, parseSums, requireMinisign } from "./official-release";
import { compileDriver } from "./replay-build";
import { CHUNKINGS, chunkOps, encodeOps } from "./replay-chunk";
import { normalizeState, type State, stateDigest } from "./replay-compare";
import { CONFIGS, EVENTS, encodeKeys, keyValues } from "./replay-keys";
import { runDriver } from "./replay-run";
import { STREAMS } from "./replay-streams";
import {
	PACKAGE_DIR,
	PACKAGE_LOCAL_ONLY,
	STRICT_ENV,
	type VtInputs,
} from "./vt-pane-run";
import { listHeaders } from "./vt-release";
import {
	type FileMap,
	fileMap,
	type SuiteRun,
	suiteRun,
} from "./vt-update-suite";

export const SLICES = [
	"macos-arm64_x86_64",
	"ios-arm64",
	"ios-arm64-simulator",
];
const BUILD_PATTERN = "xcodebuild |zig build|swift-build|swift-frontend";

/** The release folder of another version beside the pinned one. */
export function releaseDir(pin: VtInputs, version: string): string {
	return pin.release_dir.replace(/[^/]+\/$/, `${version}/`);
}

export interface SumsCheck {
	sha256sums_sha256: string;
	trusted_comment: string;
	xcframework_sha256: string;
}

/**
 * Fetch a release's SHA256SUMS and signature into a fresh folder, verify the
 * signature with the pinned key, and read the XCFramework's digest from the
 * signed list. A missing line or a bad signature throws.
 */
export function signedSums(
	work: string,
	dir: string,
	version: string,
	key: string,
	minisign: string,
): SumsCheck {
	requireMinisign(minisign);
	const sums = download(`${dir}SHA256SUMS`, work, `sums-${version}`);
	const sig = download(`${dir}SHA256SUMS.minisig`, work, `sig-${version}`);
	cpSync(sig.path, `${sums.path}.minisig`);
	const trusted = minisignVerify(minisign, key, sums.path);
	const name = `ghostty-vt-${version}.xcframework.zip`;
	const digest = parseSums(readFileSync(sums.path, "utf8")).get(name);
	if (!digest) throw new Error(`${version}: SHA256SUMS does not list ${name}`);
	return {
		sha256sums_sha256: sums.sha256,
		trusted_comment: trusted,
		xcframework_sha256: digest,
	};
}

/** The package's input file for another release: the pin with that release's names and digests. */
export function inputsFor(
	pin: VtInputs,
	version: string,
	sums: SumsCheck,
): VtInputs {
	if (version === pin.version) return pin;
	return {
		...pin,
		version,
		release_dir: releaseDir(pin, version),
		xcframework: {
			...pin.xcframework,
			name: `ghostty-vt-${version}.xcframework.zip`,
			sha256: sums.xcframework_sha256,
		},
		sha256sums_sha256: sums.sha256sums_sha256,
	};
}

export interface Fetched {
	xcframework: string;
	headers: string;
	library: string;
	trusted_comment: string;
	header_version: string;
	/** Each slice's headers, read: they must be equal across slices. */
	slice_headers_equal: boolean;
}

export function readHeaders(root: string): Record<string, string> {
	return Object.fromEntries(
		listHeaders(root).map((h) => [h, readFileSync(join(root, h), "utf8")]),
	);
}

/** 93-vt-pane-run.ts's fetch and verification, for any version's inputs. */
export function fetchRelease(work: string, inputs: VtInputs): Fetched {
	const sub = join(work, `release-${inputs.version}`);
	mkdirSync(sub);
	const v = fetchVerified(sub, inputs);
	const slice = (s: string) => join(v.xcframework, s, "Headers");
	const texts = SLICES.filter((s) => existsSync(slice(s))).map((s) =>
		JSON.stringify(readHeaders(slice(s))),
	);
	return {
		xcframework: v.xcframework,
		headers: slice(SLICES[0] as string),
		library: join(v.xcframework, SLICES[0] as string, "libghostty-vt.a"),
		trusted_comment: v.trustedComment,
		header_version: v.headerVersion,
		slice_headers_equal:
			texts.length === SLICES.length && new Set(texts).size === 1,
	};
}

/** Every package file outside the local-only folders, as text, keyed by its path in the repository. */
export function packageTexts(
	dir: string,
	prefix = PACKAGE_DIR,
): Record<string, string> {
	const out: Record<string, string> = {};
	const walk = (rel: string): void => {
		for (const name of readdirSync(join(dir, rel))) {
			if (PACKAGE_LOCAL_ONLY.includes(name)) continue;
			const child = rel ? `${rel}/${name}` : name;
			if (statSync(join(dir, child)).isDirectory()) walk(child);
			else out[`${prefix}/${child}`] = readFileSync(join(dir, child), "utf8");
		}
	};
	walk("");
	return out;
}

export interface Edit {
	path: string;
	from: string;
	to: string;
}

/** Apply edits to a staged package; an edit whose text is absent throws. */
export function applyEdits(pkg: string, edits: Edit[]): void {
	for (const e of edits) {
		const file = join(pkg, e.path.slice(PACKAGE_DIR.length + 1));
		const text = readFileSync(file, "utf8");
		if (!text.includes(e.from))
			throw new Error(`${e.path}: the text to replace is absent`);
		writeFileSync(file, text.split(e.from).join(e.to));
	}
}

/** The package input file rewritten for one release, in the tracked file's format. */
export function inputsText(inputs: VtInputs): string {
	return `${JSON.stringify(inputs, null, 2)}\n`;
}

/** Wait while a build that is not ours runs; one build at a time on this Mac. */
export function waitForOtherBuilds(maxSeconds = 3600): number {
	const start = Date.now();
	for (;;) {
		const r = spawnSync("/usr/bin/pgrep", ["-f", BUILD_PATTERN], {
			encoding: "utf8",
		});
		const pids = (r.stdout ?? "").split("\n").filter((l) => l.trim() !== "");
		if (pids.length === 0) return Math.round((Date.now() - start) / 1000);
		if (Date.now() - start > maxSeconds * 1000)
			throw new Error(`another build still runs after ${maxSeconds} s`);
		spawnSync("/bin/sleep", ["15"]);
	}
}

export interface AttemptRun {
	files: FileMap;
	build_exit: number | null;
	suite: SuiteRun | null;
}

/** Stage, build and run the suite once with libdispatch strict, as 93 stages and runs it. */
export function runAttempt(
	work: string,
	label: string,
	fetched: Fetched,
	inputs: VtInputs,
	inputsChanged: boolean,
	edits: Edit[],
	declared: string[],
): AttemptRun {
	const root = buildRoot(work, label);
	const pkg = stagePackage(
		root,
		fetched.xcframework,
		inputs.xcframework.link_as,
	);
	if (inputsChanged)
		writeFileSync(join(pkg, "vt-inputs.json"), inputsText(inputs));
	applyEdits(pkg, edits);
	const files = fileMap(packageTexts(pkg));
	waitForOtherBuilds();
	const build = swift(
		root,
		pkg,
		["build", "--build-tests"],
		join(work, `${label}-build.log`),
	);
	let suite: SuiteRun | null = null;
	if (build.status === 0) {
		const test = swift(
			root,
			pkg,
			["test", "--skip-build"],
			join(work, `${label}-test.log`),
			STRICT_ENV,
		);
		suite = suiteRun(test.log, test.status, declared);
	}
	removeRoot(work, root);
	return { files, build_exit: build.status, suite };
}

export interface ReplaySide {
	build_info: Record<string, unknown>;
	digests: Record<string, Record<string, string | null>>;
	/** The exit status, or 128 plus the signal number when a signal ended the driver (lib/replay-run.ts). */
	exits: Record<string, Record<string, number>>;
	/** For each run that did not exit 0: its signal or exit status and the library's panic line. */
	crashes?: Record<string, Record<string, string>>;
	keys: string[][];
}

/** Compile the replay driver against one release and run every stream at every chunking; states stay in memory. */
export function replayRelease(
	work: string,
	version: string,
	fetched: Fetched,
	states: Map<string, State>,
): ReplaySide {
	const dir = join(work, `replay-${version}`);
	mkdirSync(dir);
	const driver = compileDriver(
		join(dir, "driver"),
		fetched.headers,
		fetched.library,
	);
	if (driver.defined_yen !== 0 || driver.defined_ghostty === 0)
		throw new Error(
			`${version}: the driver does not link only the release library`,
		);
	const side: ReplaySide = {
		build_info: JSON.parse(mustOk(driver.binary, ["info"])),
		digests: {},
		exits: {},
		keys: [],
	};
	for (const s of STREAMS) {
		side.digests[s.name] = {};
		side.exits[s.name] = {};
		for (const c of CHUNKINGS) {
			const file = join(dir, `${s.name}-${c.name}.yrp`);
			writeFileSync(file, encodeOps(s.cols, s.rows, chunkOps(s, c)));
			// A crash is that run's result; the rehearsal goes on (lib/replay-run.ts).
			const r = runDriver(driver.binary, file);
			(side.exits[s.name] as Record<string, number>)[c.name] = r.exit;
			if (r.crash !== null) {
				(side.digests[s.name] as Record<string, string | null>)[c.name] = null;
				side.crashes ??= {};
				side.crashes[s.name] = { ...side.crashes[s.name], [c.name]: r.crash };
				continue;
			}
			const state = normalizeState(r.stdout);
			(side.digests[s.name] as Record<string, string | null>)[c.name] =
				stateDigest(state);
			states.set(`${s.name}|${c.name}`, state);
		}
	}
	const keysFile = join(dir, "keys.yrk");
	writeFileSync(
		keysFile,
		encodeKeys(keyValues(fetched.headers), EVENTS, CONFIGS),
	);
	side.keys = (
		JSON.parse(mustOk(driver.binary, ["keys", keysFile])) as {
			configs: string[][];
		}
	).configs;
	return side;
}

function mustOk(cmd: string, args: string[]): string {
	const r = run(cmd, args, { cwd: REPO_ROOT });
	if (r.status !== 0) throw new Error(`${cmd} ${args[0]} exited ${r.status}`);
	return r.stdout;
}
