import { afterAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { canonicalJson, sha256 } from "../scripts/lib/rebuild-data";
import type { CandidateIdentity } from "../scripts/rebuild/lib/candidate-builds";
import { bundleManifest } from "../scripts/rebuild/lib/candidate-root-build";
import {
	builtFromTar,
	checkBuiltInstall,
	FIX_LITERALS,
	installBuiltScript,
} from "../scripts/rebuild/lib/guest-built";

// Every guest run of the candidate unpacks the signed tar the receipt names,
// packs its app once and installs that archive in the clone. The app here is a
// stand-in: a property list and an executable's text, never run.

const ROOT = join(import.meta.dir, "..");
const temp = mkdtempSync(join(tmpdir(), "yen-228-"));
afterAll(() => rmSync(temp, { recursive: true, force: true }));

const NOW = { files: 10, sha256: `sha256:${"b".repeat(64)}` };

/** A stand-in signed tar and the identity its receipt gives. */
function candidate(
	name: string,
	literals: string[],
	stray = false,
): { tar: string; scratch: string; build: CandidateIdentity } {
	const dir = join(temp, name);
	const app = join(dir, "YEN.app");
	mkdirSync(join(app, "Contents/MacOS"), { recursive: true });
	writeFileSync(join(app, "Contents/MacOS/yen"), literals.join("\0"));
	writeFileSync(
		join(app, "Contents/Info.plist"),
		`<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>CFBundleExecutable</key><string>yen</string>
<key>CFBundleIdentifier</key><string>com.yenchat.yen</string>
<key>CFBundleShortVersionString</key><string>2.000</string>
<key>YENCommit</key><string>abc1234</string>
</dict></plist>
`,
	);
	if (stray) writeFileSync(join(dir, "note.txt"), "x");
	const tar = join(temp, `${name}.tar`);
	const packed = spawnSync(
		"tar",
		["--no-mac-metadata", "-cf", tar, "-C", dir, ...readdirSync(dir)],
		{ encoding: "utf8" },
	);
	expect(packed.status).toBe(0);
	return {
		tar,
		scratch: join(temp, `${name}-scratch`),
		build: {
			commit: "abc1234".padEnd(40, "0"),
			host_inputs: NOW,
			manifest_sha256: sha256(canonicalJson(bundleManifest(app))),
			tar_sha256: sha256(readFileSync(tar)),
		} as CandidateIdentity,
	};
}

/** The folders whose apps were taken out of LaunchServices, which this test never reads. */
const unregistered: string[] = [];

const take = (
	c: ReturnType<typeof candidate>,
	build: Partial<CandidateIdentity> = {},
	now = NOW,
) =>
	builtFromTar(ROOT, c.tar, c.scratch, { ...c.build, ...build }, now, (dir) =>
		unregistered.push(dir),
	);

describe("the app a guest run installs", () => {
	const good = candidate("good", FIX_LITERALS);

	test("is the signed tar's, packed once and recorded", () => {
		const first = take(good);
		expect(first.record).toMatchObject({
			bundle_id: "com.yenchat.yen",
			candidate: { tar_sha256: good.build.tar_sha256 },
			commit: "abc1234",
			version: "2.000",
		});
		expect(first.record.archive_sha256).toBe(sha256(first.archive));
		const listed = spawnSync(
			"tar",
			["-tzf", join(good.scratch, "built-app.tgz")],
			{ encoding: "utf8" },
		);
		expect(listed.stdout).toContain("YEN.app/Contents/MacOS/yen");
		expect(take(good).record.archive_sha256).toBe(first.record.archive_sha256);
		// The unpacked copy leaves neither a file nor an app registration.
		expect(unregistered).toHaveLength(2);
		expect(readdirSync(good.scratch).sort()).toEqual([
			"built-app.json",
			"built-app.tgz",
		]);
	});

	test("is refused when the tar, its bundle or the tree is another one", () => {
		expect(() => take(good, { tar_sha256: "0".repeat(64) })).toThrow(
			/not the signed copy of the candidate/,
		);
		expect(() => take(good, { manifest_sha256: "0".repeat(64) })).toThrow(
			/not the bundle the candidate receipt names/,
		);
		expect(() => take(good, {}, { ...NOW, files: 11 })).toThrow(
			/other host inputs/,
		);
		expect(() => take(candidate("stray", FIX_LITERALS, true))).toThrow(
			/note\.txt beside YEN\.app/,
		);
	});

	// Without this check the sidebar's git read opens the system's offer to
	// install the developer tools on a Mac that has none.
	test("is refused when its executable lacks the developer-tools check", () => {
		expect(() => take(candidate("nofix", FIX_LITERALS.slice(1)))).toThrow(
			/not built from the fix/,
		);
	});

	test("is the packed one in the guest", () => {
		const { record } = take(good);
		const seen = new Map([
			["archive_sha256", "verified"],
			["bundle_id", "com.yenchat.yen"],
			["version", "2.000"],
			["commit", "abc1234"],
		]);
		expect(() => checkBuiltInstall(seen, record)).not.toThrow();
		expect(() =>
			checkBuiltInstall(new Map(seen).set("commit", "fff0000"), record),
		).toThrow(/installed commit fff0000 is not the built abc1234/);
		expect(() =>
			checkBuiltInstall(new Map(seen).set("archive_sha256", ""), record),
		).toThrow(/not verified/);
		const script = installBuiltScript(
			"/Users/Shared/yen-run",
			"/Applications/YEN.app",
			"a".repeat(64),
		);
		expect(spawnSync("/bin/sh", ["-n"], { input: script }).status).toBe(0);
		expect(script).toContain("com.apple.quarantine");
		expect(() => installBuiltScript("/x", "/y", "nothex")).toThrow(/digest/);
	});
});
