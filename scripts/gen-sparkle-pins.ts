#!/usr/bin/env bun
/**
 * Write scripts/release/sparkle-pins.json: the code digest of each Sparkle executable that
 * ships in YEN.app, taken from the Swift package the app project resolves.
 *
 * Package.resolved names the package revision, Package.swift at that revision names the
 * binary artifact and its SHA-256, and the artifact must have that digest. The digests are
 * those of scripts/release/macho-code.py, which a new signature does not change.
 * `12-verify-vendor-audit.sh --app` compares the app with them, and
 * tests/251-release-app-contents.test.ts fails when the project resolves another Sparkle.
 * Run this script then, in the same change.
 *
 *   bun scripts/gen-sparkle-pins.ts            write the pins
 *   bun scripts/gen-sparkle-pins.ts --check    compare the committed pins, write nothing
 * Prints RAN|sparkle-pins|... or FAIL and exits 1. It downloads the artifact.
 */
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sha256 } from "./lib/rebuild-data";
import { spmPin } from "./lib/third-party-components";

export const PINS_PATH = "scripts/release/sparkle-pins.json";
const CODE_TOOL = join(import.meta.dir, "release/macho-code.py");
const RESOLVED =
	"yen-app/YEN.xcodeproj/project.xcworkspace/xcshareddata/swiftpm/Package.resolved";
const SOURCE = "https://raw.githubusercontent.com/sparkle-project/Sparkle";
/** The framework Xcode embeds, in the artifact. */
const FRAMEWORK = "Sparkle.xcframework/macos-arm64_x86_64/Sparkle.framework";

export interface SparklePins {
	version: string;
	revision: string;
	artifact: { url: string; sha256: string };
	/** The path in Sparkle.framework, then the architecture, then the code digest. */
	files: Record<string, Record<string, string>>;
}

/** The binary artifact a Package.swift declares. */
export function declaredArtifact(
	packageSwift: string,
): SparklePins["artifact"] {
	const value = (name: string): string => {
		const found = new RegExp(`^let ${name} = "([^"]+)"$`, "m").exec(
			packageSwift,
		)?.[1];
		if (!found) throw new Error(`Package.swift declares no ${name}`);
		return found;
	};
	const digest = value("checksum");
	if (!/^[0-9a-f]{64}$/.test(digest))
		throw new Error("Package.swift declares a checksum that is no SHA-256");
	return {
		url: value("url").replace("\\(tag)", value("tag")),
		sha256: digest,
	};
}

function run(cmd: string, args: string[]): string {
	const r = spawnSync(cmd, args, { encoding: "utf8" });
	if (r.status !== 0)
		throw new Error(`${cmd} ${args[0]}: ${r.stdout}${r.stderr}`.trim());
	return r.stdout;
}

/** The code digests of every Mach-O file of the framework in an unpacked artifact. */
function frameworkPins(dir: string): SparklePins["files"] {
	const out = run("python3", ["-I", CODE_TOOL, "pins", join(dir, FRAMEWORK)]);
	const files = JSON.parse(out) as SparklePins["files"];
	if (Object.keys(files).length === 0)
		throw new Error("the artifact holds no executable");
	return files;
}

/** The pins of an artifact, which must be the one the package declares. */
export function pinsOf(
	pin: { version: string; revision: string },
	packageSwift: string,
	archive: Buffer,
): SparklePins {
	const artifact = declaredArtifact(packageSwift);
	if (sha256(archive) !== artifact.sha256)
		throw new Error("the artifact is not the one Package.swift declares");
	const dir = mkdtempSync(join(tmpdir(), "yen-sparkle-pins-"));
	try {
		const zip = join(dir, "artifact.zip");
		writeFileSync(zip, archive);
		run("/usr/bin/ditto", ["-x", "-k", zip, join(dir, "artifact")]);
		return {
			version: pin.version,
			revision: pin.revision,
			artifact,
			files: frameworkPins(join(dir, "artifact")),
		};
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
}

async function fetched(url: string): Promise<Buffer> {
	const response = await fetch(url);
	if (!response.ok) throw new Error(`${url} answered ${response.status}`);
	return Buffer.from(await response.arrayBuffer());
}

async function main(): Promise<void> {
	const root = join(import.meta.dir, "..");
	const { version, revision } = spmPin(root, RESOLVED, "sparkle");
	const source = (
		await fetched(`${SOURCE}/${revision}/Package.swift`)
	).toString("utf8");
	const archive = await fetched(declaredArtifact(source).url);
	const pins = pinsOf({ version, revision }, source, archive);
	const text = `${JSON.stringify(pins, null, "\t")}\n`;
	const target = join(root, PINS_PATH);
	if (!process.argv.includes("--check")) writeFileSync(target, text);
	else if (readFileSync(target, "utf8") !== text)
		throw new Error(`${PINS_PATH} is stale; run without --check`);
	const files = Object.values(pins.files);
	console.log(
		`RAN|sparkle-pins|version=${version} files=${files.length} slices=${files.flatMap((f) => Object.keys(f)).length} artifact=${pins.artifact.sha256}`,
	);
}

if (import.meta.main) {
	try {
		await main();
	} catch (error) {
		console.error(`FAIL|sparkle-pins|${(error as Error).message}`);
		process.exit(1);
	}
}
