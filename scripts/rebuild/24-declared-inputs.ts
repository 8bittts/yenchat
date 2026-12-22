// Write the declared inputs of a clean root (`_docs/16-rebuild.md` →
// Clean-root builds and maps) from the reference pins, the vendored tree and
// the committed host-tools trace. `86-candidate-root.ts`, the audit and the
// candidate gates read the engine pin and the inputs' digest from it.
//
// Usage: bun scripts/rebuild/24-declared-inputs.ts [--check] [--vendor <dir>]
// --vendor names the vendored folder; the default is the live one.
// Prints RAN|declared-inputs|..., or FAIL and exit 1.

import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { join } from "node:path";
import { canonicalJson, sha256 } from "../lib/rebuild-data";
import {
	DECLARED_INPUTS,
	type DeclaredInputs,
	declaredInputsFrom,
	digestTree,
	HOST_TOOLS_TRACE,
	type HostTool,
	type ReferencePins,
} from "./lib/build-root";
import { writeOrCheck } from "./lib/exit-data";
import { argValue, gitShow, REPO_ROOT } from "./lib/host";

const VENDOR_DIR = "yen-terminal/customizations/vendor";

/** `--vendor <dir>`, or the live vendor folder; each pinned binary must carry its pin from rebuild/reference.json. */
function vendorDir(): string {
	const arg = argValue("--vendor");
	if (arg === undefined) return join(REPO_ROOT, VENDOR_DIR);
	if (!existsSync(arg) || !statSync(arg).isDirectory())
		throw new Error(`--vendor ${arg} is not a folder`);
	return realpathSync(arg);
}

function reference(): ReferencePins {
	return JSON.parse(
		readFileSync(join(REPO_ROOT, "rebuild/reference.json"), "utf8"),
	) as ReferencePins;
}

function sparkleKey(): string {
	const artifact = JSON.parse(
		readFileSync(
			join(REPO_ROOT, "rebuild/captures/reference-artifact.json"),
			"utf8",
		),
	) as { app: { info_plist: { SUPublicEDKey: string } } };
	const key = artifact.app.info_plist.SUPublicEDKey;
	if (!/^[A-Za-z0-9+/=]{40,}$/.test(key))
		throw new Error("the reference artifact has no SUPublicEDKey");
	return key;
}

/** The host tools the committed trace record lists. */
function tracedTools(): HostTool[] {
	const path = join(REPO_ROOT, HOST_TOOLS_TRACE);
	if (!existsSync(path)) throw new Error(`${HOST_TOOLS_TRACE} is missing`);
	return (JSON.parse(readFileSync(path, "utf8")) as { tools: HostTool[] })
		.tools;
}

function manifestFromRepo(): DeclaredInputs {
	const ref = reference();
	const record = gitShow(ref.release.record_commit, ref.release.record_path);
	return declaredInputsFrom(
		ref,
		sha256(record),
		digestTree(vendorDir()).map((f) => ({
			path: f.name,
			sha256: f.sha256,
		})),
		sha256(sparkleKey()),
		tracedTools(),
	);
}

function main(): void {
	const check = process.argv.includes("--check");
	const stale = writeOrCheck(
		REPO_ROOT,
		[[DECLARED_INPUTS, canonicalJson(manifestFromRepo())]],
		check,
	);
	if (check && stale > 0) throw new Error(`stale=${stale}`);
	console.log(`RAN|declared-inputs|${check ? "stale=0" : `written=${stale}`}`);
}

if (import.meta.main) {
	try {
		main();
	} catch (error) {
		console.error(`FAIL|declared-inputs|${(error as Error).message}`);
		process.exit(1);
	}
}
