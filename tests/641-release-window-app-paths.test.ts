// The release window lets a release go on while upstream Ghostty is ahead of
// the audited baseline. It must refuse while work on the app or the engine is
// not committed, because the release would then ship code that no audit read.
// `02-sync-versions.sh` writes the version into 2 of those files before the
// build, so a second release attempt finds exactly that edit.

import { afterAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

const LIB = join(import.meta.dir, "../scripts/lib/release-vendor-window.sh");
const PROJECT = "yen-app/YEN.xcodeproj/project.pbxproj";
const MODEL = "rebuild/tracked/project-model.json";
const project = (version: string, build: string, floor = "27.0") =>
	`MACOSX_DEPLOYMENT_TARGET = ${floor};\nMARKETING_VERSION = ${version};\nCURRENT_PROJECT_VERSION = ${build};\n`;
const model = (version: string, build: string, name = "YEN") =>
	`{\n"PRODUCT_NAME": "${name}",\n"MARKETING_VERSION": "${version}",\n"CURRENT_PROJECT_VERSION": "${build}"\n}\n`;

const root = mkdtempSync(join(tmpdir(), "yen-relwin-app-"));
const remote = mkdtempSync(join(tmpdir(), "yen-relwin-app-remote-"));
afterAll(() => {
	rmSync(root, { recursive: true, force: true });
	rmSync(remote, { recursive: true, force: true });
});

function git(...args: string[]): void {
	const r = spawnSync("git", args, { cwd: root, encoding: "utf8" });
	if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
}

function write(path: string, text: string): void {
	mkdirSync(dirname(join(root, path)), { recursive: true });
	writeFileSync(join(root, path), text);
}

spawnSync("git", ["init", "--bare", "-q", remote]);
git("init", "-q", "-b", "main", ".");
git("config", "user.email", "t@t");
git("config", "user.name", "t");
for (const path of [
	"yen-terminal/.ghostty-baseline",
	"yen-terminal/.zmx-baseline",
	"yen-terminal/.applescript-verified",
	"yen-terminal/prepare-engine.sh",
	"yen-app/engine.json",
	"yen-app/inherited/macos/App.swift",
	"rebuild/host/inherited-files.tsv",
	"scripts/lib/engine-prep/patch-plan.json",
	"_docs/04-security.md",
])
	write(path, "committed\n");
write(PROJECT, project("2.000", "2000"));
write(MODEL, model("2.000", "2000"));
git("add", "-A");
git("commit", "-qm", "vendor: update ghostty to abc");
git("remote", "add", "origin", remote);
git("push", "-q", "origin", "main");

function judge(where = root, path = process.env.PATH ?? ""): string {
	const r = spawnSync(
		"bash",
		[
			"-c",
			'source "$1"; if release_vendor_window_accepts_ghostty "$2"; then echo ACCEPT; else echo "REFUSE $RELEASE_VENDOR_WINDOW_REASON"; fi',
			"judge",
			LIB,
			where,
		],
		{ encoding: "utf8", env: { ...process.env, PATH: path } },
	);
	return r.stdout.trim();
}

/** The judgment with these files changed; the tree is clean again after it. */
function changed(files: Record<string, string>): string {
	for (const [path, text] of Object.entries(files)) write(path, text);
	try {
		return judge();
	} finally {
		git("reset", "-q", "--hard");
		git("clean", "-qfd");
	}
}

describe("the release window", () => {
	test("accepts the committed tree", () => {
		expect(judge()).toBe("ACCEPT");
	});

	test.each([
		"yen-terminal/.zmx-baseline",
		"yen-terminal/prepare-engine.sh",
		"yen-app/engine.json",
		"yen-app/inherited/macos/App.swift",
		"yen-app/inherited/macos/New.swift",
		"rebuild/host/inherited-files.tsv",
		"scripts/lib/engine-prep/patch-plan.json",
	])("refuses uncommitted work in %s", (path) => {
		const said = changed({ [path]: "edited\n" });
		expect(said).toStartWith("REFUSE");
		expect(said).toContain("in the working tree");
	});

	test("accepts the version that the release writes, and no other edit of those files", () => {
		expect(
			changed({
				[PROJECT]: project("2.001", "2001"),
				[MODEL]: model("2.001", "2001"),
			}),
		).toBe("ACCEPT");
		expect(changed({ [PROJECT]: project("2.001", "2001", "26.0") })).toContain(
			PROJECT,
		);
		expect(changed({ [MODEL]: model("2.001", "2001", "Other") })).toContain(
			MODEL,
		);
	});

	test("accepts the stamp that the AppleScript check of a first attempt wrote", () => {
		expect(
			changed({ "yen-terminal/.applescript-verified": "commit=def\n" }),
		).toBe("ACCEPT");
	});

	test("refuses when git cannot read the state of the tree", () => {
		const bin = mkdtempSync(join(remote, "bin-"));
		const real = Bun.which("git");
		writeFileSync(
			join(bin, "git"),
			`#!/bin/bash\ncase " $* " in *" status "*) exit 128 ;; esac\nexec "${real}" "$@"\n`,
			{ mode: 0o755 },
		);
		expect(judge(root, `${bin}:${process.env.PATH}`)).toStartWith("REFUSE");
	});
});
