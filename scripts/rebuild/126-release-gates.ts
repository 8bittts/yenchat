// Run the release gates on a copy of the finished files of the candidate, and
// judge the record of that run (`_docs/16-rebuild.md` → Release gate record).
//
// --run copies the folder of a built release (`release/YEN.app` and `files/`)
//   into `--work`, runs every gate there, and writes
//   `rebuild/release-gates.json`. The folder itself is only read. No window
//   opens, no signing key is read and nothing is uploaded: the image's layout
//   is judged without Finder, and the update signature with the public key.
// --check judges the committed record offline.
//
// Usage:
//   bun scripts/rebuild/126-release-gates.ts --run --release <dir> --work <scratch>
//   bun scripts/rebuild/126-release-gates.ts [--check]
// Prints RAN|release-gates|... or FAIL and exits 1.

import { cpSync, existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { canonicalJson, sha256 } from "../lib/rebuild-data";
import { writeChecked } from "./lib/checked-write";
import { argValue, checkWorkDir, freshDir, REPO_ROOT, run } from "./lib/host";
import {
	GATES_RECORD,
	type GateRun,
	type GatesRecord,
	gateFindings,
	RELEASE_GATE,
	readGateFacts,
	readGatesRecord,
	SHIPPED_CHECK,
	SIGNING_CHECK,
} from "./lib/release-gates";
import { privateFindings } from "./lib/signed-candidate-check";

/** What each gate reads from the shell; no credential reaches one. */
const ENV: NodeJS.ProcessEnv = {
	NODE_ENV: "production",
	HOME: homedir(),
	PATH: process.env.PATH ?? "",
	TMPDIR: process.env.TMPDIR ?? "/tmp",
	LANG: "en_US.UTF-8",
	YEN_DMG_LAYOUT_SKIP_FINDER_CHECK: "1",
};

function gate(work: string, cmd: string, args: string[]): GateRun {
	const r = run(cmd, args, { env: ENV });
	const lines = `${r.stdout}\n${r.stderr}`
		.replaceAll(work, "<work>")
		// The first characters of a public key or signature, which a secret scan refuses.
		.replace(/: [\w+/=]{20}\.\.\.$/gm, ": <value>")
		.split("\n")
		.map((l) => l.trim())
		.filter((l) => /\w/.test(l) && !l.startsWith("origin="));
	return { exit: r.status, lines };
}

/**
 * The signing check reads `public/stable` of its own checkout and signs the
 * image again when it finds `sign_update`. This tree holds the release files
 * and no such tool, so it never reaches the signing key.
 */
function signingTree(work: string, files: string): string {
	const tree = join(work, "signing-tree");
	const parts: [string, string][] = [
		[join(REPO_ROOT, SIGNING_CHECK), SIGNING_CHECK],
		[join(REPO_ROOT, "scripts/lib"), "scripts/lib"],
		[
			join(REPO_ROOT, "yen-app/inherited/macos/YEN-Info.plist"),
			"yen-app/inherited/macos/YEN-Info.plist",
		],
		[files, "public/stable"],
	];
	for (const [from, to] of parts) {
		mkdirSync(dirname(join(tree, to)), { recursive: true });
		cpSync(from, join(tree, to), { recursive: true });
	}
	return join(tree, SIGNING_CHECK);
}

function judgeCopy(work: string, release: string): GatesRecord {
	const copied = run("/bin/cp", ["-cRp", release, join(work, "copy")]);
	if (copied.status !== 0) throw new Error(`cp: ${copied.stderr.trim()}`);
	const app = join(work, "copy/release/YEN.app");
	const files = join(work, "copy/files");
	const { version } = JSON.parse(
		readFileSync(join(files, "version.json"), "utf8"),
	);
	const image = join(files, `yen-${version.replace(".", "")}.dmg`);
	const { commit } = readGateFacts(REPO_ROOT);
	const [shipped = "", flag = ""] = SHIPPED_CHECK.split(" ");
	return {
		commit,
		version,
		image_sha256: sha256(readFileSync(image)),
		runs: {
			[SHIPPED_CHECK]: gate(work, process.execPath, [shipped, flag, app]),
			spctl: gate(work, "/usr/sbin/spctl", ["-a", "-t", "exec", "-vv", app]),
			stapler: gate(work, "/usr/bin/xcrun", ["stapler", "validate", image]),
			[RELEASE_GATE]: gate(work, "/bin/bash", [
				join(REPO_ROOT, RELEASE_GATE),
				"--app",
				app,
				"--commit",
				commit,
				"--release-dir",
				files,
			]),
			[SIGNING_CHECK]: gate(work, "/bin/bash", [signingTree(work, files)]),
		},
	};
}

function runGates(): void {
	const release = resolve(argValue("--release") ?? "");
	for (const part of ["release/YEN.app", "files/version.json"])
		if (!argValue("--release") || !existsSync(join(release, part)))
			throw new Error(`--release <dir> must hold ${part}`);
	const work = freshDir(checkWorkDir(argValue("--work")), "release-gates");
	try {
		const text = canonicalJson(judgeCopy(work, release));
		const found = privateFindings(REPO_ROOT, text);
		if (found.length > 0) throw new Error(found.join("; "));
		writeChecked(GATES_RECORD, text);
	} finally {
		rmSync(work, { recursive: true, force: true });
	}
}

function main(): void {
	if (process.argv.includes("--run")) runGates();
	const record = readGatesRecord(REPO_ROOT);
	const findings = gateFindings(record, readGateFacts(REPO_ROOT));
	for (const f of findings) console.error(`FINDING|release-gates|${f}`);
	const receipt = `version=${record?.version ?? "none"} runs=${Object.keys(record?.runs ?? {}).length} findings=${findings.length}`;
	if (findings.length > 0) throw new Error(receipt);
	console.log(`RAN|release-gates|${receipt}`);
}

if (import.meta.main) {
	try {
		main();
	} catch (error) {
		console.error(`FAIL|release-gates|${(error as Error).message}`);
		process.exit(1);
	}
}
