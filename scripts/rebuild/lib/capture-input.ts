// The app a runtime capture runs (`_docs/16-rebuild.md` → Captures).
//
// A capture launches only the verify copy that `scripts/manual/18-make-verify-copy.sh`
// makes (`com.yenchat.yenverify`, Developer ID signed). A bundle with the
// release identifier shares the installed app's preference domain and would
// not be found by the harness's `pgrep -x yenverify`, so it would run on
// unstopped; `guardedOpen` refuses it before `open` runs.
//
// `unpackSignedTar` takes the candidate's signed copy only when the tar is the
// one `rebuild/build/candidate/signed.json` names, this tree's host inputs are
// the receipt's, and the unpacked bundle and its `YENCommit` are the receipt's.

import { spawnSync } from "node:child_process";
import {
	existsSync,
	lstatSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { canonicalJson, sha256 } from "../../lib/rebuild-data";
import type { CandidateIdentity } from "./candidate-builds";
import { bundleManifest } from "./candidate-root-build";
import type { HostInputs } from "./host-inputs";

export const VERIFY_IDENTIFIER = "com.yenchat.yenverify";
export const VERIFY_EXECUTABLE = "yenverify";

export interface CaptureSource {
	kind: "signed-tar" | "app";
	manifest_sha256: string;
	tar_sha256: string | null;
	yen_commit: string | null;
}

function plistValue(app: string, key: string): string | null {
	const r = spawnSync(
		"/usr/bin/plutil",
		["-extract", key, "raw", join(app, "Contents/Info.plist")],
		{ encoding: "utf8" },
	);
	const value = r.stdout?.trim() ?? "";
	return r.status === 0 && value !== "" ? value : null;
}

/** Throws unless `app` is a verify copy: its identifier and its renamed executable. */
export function assertVerifyCopy(app: string): void {
	const id = plistValue(app, "CFBundleIdentifier");
	if (id !== VERIFY_IDENTIFIER)
		throw new Error(
			`refusing to launch ${String(id)}: a capture launches only ${VERIFY_IDENTIFIER}`,
		);
	if (
		plistValue(app, "CFBundleExecutable") !== VERIFY_EXECUTABLE ||
		!existsSync(join(app, "Contents/MacOS", VERIFY_EXECUTABLE))
	)
		throw new Error(
			`refusing to launch a copy without its ${VERIFY_EXECUTABLE} executable`,
		);
}

/**
 * Run `argv` (an `open` command line) only after `app` passed
 * `assertVerifyCopy` and `-a` names exactly that app.
 */
export function guardedOpen(
	app: string,
	argv: string[],
	exec: (argv: string[]) => void,
): void {
	assertVerifyCopy(app);
	const at = argv.indexOf("-a");
	if (at < 0 || argv[at + 1] !== app)
		throw new Error("the open command's -a does not name the checked copy");
	exec(argv);
}

/** The digest the receipts use for a bundle: its canonical manifest. */
export function manifestSha256(app: string): string {
	return sha256(canonicalJson(bundleManifest(app)));
}

/** The source facts of an app given by path (`--app`). */
export function appSource(app: string): CaptureSource {
	return {
		kind: "app",
		manifest_sha256: manifestSha256(app),
		tar_sha256: null,
		yen_commit: plistValue(app, "YENCommit"),
	};
}

/** Unpack the signed copy into a new folder under `scratch` after every check. */
export function unpackSignedTar(
	tar: string,
	scratch: string,
	build: CandidateIdentity,
	now: HostInputs,
): { app: string; source: CaptureSource } {
	if (!lstatSync(tar, { throwIfNoEntry: false })?.isFile())
		throw new Error(`${tar}: no such tar`);
	const tarSha = sha256(readFileSync(tar));
	if (tarSha !== build.tar_sha256)
		throw new Error(
			"the tar is not the signed copy the candidate receipt names",
		);
	if (
		build.host_inputs.sha256 !== now.sha256 ||
		build.host_inputs.files !== now.files
	)
		throw new Error(
			"the candidate receipt was built from other host inputs than this tree holds",
		);
	mkdirSync(scratch, { recursive: true });
	const unpack = mkdtempSync(join(scratch, "signed-"));
	const r = spawnSync(
		"/usr/bin/tar",
		["--no-mac-metadata", "-xf", tar, "-C", unpack],
		{ env: { NODE_ENV: "production", PATH: "/usr/bin:/bin" } },
	);
	if (r.status !== 0) throw new Error(`tar -xf exited ${r.status}`);
	const stray = readdirSync(unpack).filter((n) => n !== "YEN.app");
	if (stray.length > 0)
		throw new Error(`the tar holds ${stray.join(", ")} beside YEN.app`);
	const app = join(unpack, "YEN.app");
	const manifest = manifestSha256(app);
	if (manifest !== build.manifest_sha256)
		throw new Error("the unpacked bundle is not the bundle the receipt names");
	const commit = plistValue(app, "YENCommit");
	if (commit !== build.info_commit)
		throw new Error(
			`the bundle's YENCommit ${String(commit)} is not the receipt's ${build.info_commit}`,
		);
	return {
		app,
		source: {
			kind: "signed-tar",
			manifest_sha256: manifest,
			tar_sha256: tarSha,
			yen_commit: commit,
		},
	};
}

/**
 * Stage `app` as `<stage>/zig-out/YEN.app` with its own signed entitlements at
 * `<stage>/macos/YEN.entitlements`, the layout 18-make-verify-copy.sh reads.
 */
export function stageForVerifyCopy(app: string, stage: string): string {
	const zigOut = join(stage, "zig-out/YEN.app");
	mkdirSync(join(stage, "macos"), { recursive: true });
	const copy = spawnSync("/usr/bin/ditto", [app, zigOut], { encoding: "utf8" });
	if (copy.status !== 0) throw new Error(`ditto exited ${copy.status}`);
	const ent = spawnSync(
		"/usr/bin/codesign",
		["-d", "--entitlements", "-", "--xml", app],
		{ encoding: "utf8" },
	);
	if (ent.status !== 0 || !ent.stdout.includes("<plist"))
		throw new Error("the staged app carries no signed entitlements");
	writeFileSync(join(stage, "macos/YEN.entitlements"), ent.stdout);
	return zigOut;
}
