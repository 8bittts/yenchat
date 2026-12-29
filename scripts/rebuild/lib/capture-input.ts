// The app a runtime capture runs (`_docs/16-rebuild.md` → Captures).
//
// A capture launches only the verify copy that `scripts/manual/18-make-verify-copy.sh`
// makes (`com.yenchat.yenverify`, Developer ID signed). A bundle with the
// release identifier shares the installed app's preference domain and would
// not be found by the harness's `pgrep -x yenverify`, so it would run on
// unstopped; `guardedOpen` refuses it before `open` runs.

import { existsSync } from "node:fs";
import { join } from "node:path";
import { canonicalJson, sha256 } from "../../lib/rebuild-data";
import { bundleManifest } from "./candidate-root-build";
import { VERIFY_DOMAIN } from "./capture-safety";
import { plistValue } from "./host";

const VERIFY_EXECUTABLE = "yenverify";

export interface CaptureSource {
	kind: "app";
	manifest_sha256: string;
	yen_commit: string | null;
}

/** Throws unless `app` is a verify copy: its identifier and its renamed executable. */
export function assertVerifyCopy(app: string): void {
	const id = plistValue(app, "CFBundleIdentifier");
	if (id !== VERIFY_DOMAIN)
		throw new Error(
			`refusing to launch ${String(id)}: a capture launches only ${VERIFY_DOMAIN}`,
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

/** The source facts of an app given by path. */
export function appSource(app: string): CaptureSource {
	return {
		kind: "app",
		manifest_sha256: manifestSha256(app),
		yen_commit: plistValue(app, "YENCommit"),
	};
}

export function matchesCaptureCommit(
	stamp: string | null | undefined,
	commit: string,
): stamp is string {
	return (
		typeof stamp === "string" &&
		/^[0-9a-f]{7,40}$/.test(stamp) &&
		/^[0-9a-f]{40}$/.test(commit) &&
		commit.startsWith(stamp)
	);
}
