// Candidate parity (`_docs/16-rebuild.md` → Clean-root builds and maps →
// Candidate root → Candidate parity): the candidate clean root's bundle
// against the checkout-built host snapshot, and the candidate app's guest
// probes against the release's and the checkout-built host's.
//
// `--bundle <empty dir> --tar <tar>` unpacks the candidate tar into `<dir>`
// (`tar --no-mac-metadata -xf`), requires the tar's digest its text file
// names and the manifest digest root.json names, records every path as
// `57-host-bundle.ts` records the host bundle (`snapBundle`) with the facts
// each cause needs, and writes `rebuild/build/candidate/parity-bundle.json`.
// With `--build 2` the tar is the second build's: the receipt is root-2.json,
// the record parity-bundle-2.json, and `seals-2.json` keeps each signature
// record that differs from the first build's (`lib/candidate-builds.ts`).
// Every build's record also holds the link form of each thin arm64 Mach-O
// file (`links`), with and without its signature (`lib/link-variant.ts`).
// It only reads the bundle (`codesign -d`, `nm`, `otool`, `assetutil`,
// `plutil`), then unregisters any LaunchServices record under `<dir>` and
// removes the unpacked bundle.
// The default mode compares the committed records, requires each later build
// to be equal to the first under the rule of `lib/candidate-builds.ts`, and writes
// `parity.json` and the `candidate-parity` rows; `--check` compares again
// offline and fails on a broken rule or a stale file.
//
// Usage:
//   bun scripts/rebuild/49-candidate-parity.ts --bundle <empty dir> --tar <tar> [--build 2]
//   bun scripts/rebuild/49-candidate-parity.ts [--check] [--forbid <user>,<host>]
// Prints RAN|candidate-parity|... or FAIL and exits 1.

import { spawnSync } from "node:child_process";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
} from "node:fs";
import { join } from "node:path";
import { canonicalJson, sha256 } from "../lib/rebuild-data";
import { forbidFromArgs } from "./17-guest-evaluation";
import type { Snapshot } from "./57-host-bundle";
import { snapBundle } from "./57-host-bundle";
import { unregisterUnder } from "./lib/app-registration";
import {
	buildFiles,
	linksOf,
	readFirstBuild,
	sealsOf,
} from "./lib/candidate-builds";
import {
	factsOf,
	type ParityBundle,
	type ParityReceipt,
	parityDifferences,
	SNAPSHOT_FILE,
} from "./lib/candidate-parity";
import { evaluateParity, parityWrites } from "./lib/candidate-parity-check";
import { bundleManifest } from "./lib/candidate-root-build";
import { writeOrCheck } from "./lib/exit-data";
import { argValue, REPO_ROOT } from "./lib/host";

function readJson<T>(path: string): T {
	const full = join(REPO_ROOT, path);
	if (!existsSync(full)) throw new Error(`${path} is missing`);
	return JSON.parse(readFileSync(full, "utf8")) as T;
}

/** The digests the text file beside the tar names (`86-candidate-root.ts --pack`). */
function sidecar(tar: string): Record<string, string> {
	const text = readFileSync(tar.replace(/\.tar$/, ".txt"), "utf8");
	return Object.fromEntries(
		text
			.split("\n")
			.filter((l) => l.includes("="))
			.map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1)]),
	);
}

/** Unpack the tar into an empty folder; it may hold YEN.app and nothing else. */
function unpack(tar: string, dir: string): string {
	mkdirSync(dir, { recursive: true });
	if (readdirSync(dir).length > 0) throw new Error(`${dir} is not empty`);
	const r = spawnSync(
		"/usr/bin/tar",
		["--no-mac-metadata", "-xf", tar, "-C", dir],
		{ env: { NODE_ENV: "production", PATH: "/usr/bin:/bin" } },
	);
	if (r.status !== 0) throw new Error(`tar -xf exited ${r.status}`);
	const stray = readdirSync(dir).filter((n) => n !== "YEN.app");
	if (stray.length > 0)
		throw new Error(`the tar holds ${stray.join(", ")} beside YEN.app`);
	return join(dir, "YEN.app");
}

/**
 * Unpack the candidate tar into an empty `dir` and record its bundle. The
 * tar's digest must be the one its text file names, and the manifest the
 * one the build's receipt names. The unpacked copy is unregistered and removed.
 */
function bundleMode(dir: string, tar: string): void {
	const files = buildFiles(argValue("--build"));
	const receipt = readJson<ParityReceipt>(files.receipt);
	const snapshot = readJson<Snapshot>(SNAPSHOT_FILE);
	const named = sidecar(tar);
	const tarSha = sha256(readFileSync(tar));
	if (named.sha256 !== tarSha)
		throw new Error("the tar's digest is not the one its text file names");
	if (named.bundle_manifest_sha256 !== receipt.bundle.manifest_sha256)
		throw new Error(
			`the tar's text file names another manifest than ${files.receipt}`,
		);
	const app = unpack(tar, dir);
	try {
		const manifest = sha256(canonicalJson(bundleManifest(app)));
		if (manifest !== receipt.bundle.manifest_sha256)
			throw new Error(
				`the unpacked bundle is not the bundle ${files.receipt} names`,
			);
		const scratch = mkdtempSync(join(dir, "snap-"));
		const entries = snapBundle(app, dir, scratch);
		const links = linksOf(app, entries, scratch);
		rmSync(scratch, { recursive: true, force: true });
		const { differences } = parityDifferences(entries, snapshot.host);
		const bundle: ParityBundle = {
			tar_sha256: tarSha,
			manifest_sha256: manifest,
			commit: receipt.commit,
			host_inputs: receipt.host_inputs,
			entries,
			facts: factsOf(app, differences),
			links,
		};
		const outputs: [string, string][] = [[files.bundle, canonicalJson(bundle)]];
		if (files.seals) {
			const first = readFirstBuild(REPO_ROOT).receipt.bundle_manifest;
			const seals = sealsOf(app, first, receipt.bundle_manifest);
			outputs.push([files.seals, canonicalJson(seals)]);
		}
		writeOrCheck(REPO_ROOT, outputs, false);
	} finally {
		const removed = unregisterUnder(dir).length;
		rmSync(app, { recursive: true, force: true });
		console.log(
			`RAN|candidate-parity|bundle tar_sha256=${tarSha} unregistered=${removed} remaining=0`,
		);
	}
}

function main(): void {
	const dir = argValue("--bundle");
	if (dir) {
		const tar = argValue("--tar");
		if (!tar) throw new Error("--bundle needs --tar <the candidate tar>");
		bundleMode(dir, tar);
	}
	const check = process.argv.includes("--check");
	const result = evaluateParity(REPO_ROOT, forbidFromArgs());
	const stale = writeOrCheck(REPO_ROOT, parityWrites(result, check), check);
	const failures = [
		...result.findings,
		...(check && stale > 0 ? [`stale=${stale}`] : []),
	];
	if (failures.length > 0) {
		for (const f of failures) console.error(`FINDING|candidate-parity|${f}`);
		throw new Error(`${failures.length} findings`);
	}
	console.log(
		`RAN|candidate-parity|${result.summary} findings=0 ${check ? "stale=0" : `written=${stale}`}`,
	);
}

if (import.meta.main) {
	try {
		main();
	} catch (error) {
		console.error(`FAIL|candidate-parity|${(error as Error).message}`);
		process.exit(1);
	}
}
