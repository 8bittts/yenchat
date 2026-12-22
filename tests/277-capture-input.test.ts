import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { canonicalJson, sha256 } from "../scripts/lib/rebuild-data";
import type { CandidateIdentity } from "../scripts/rebuild/lib/candidate-builds";
import { bundleManifest } from "../scripts/rebuild/lib/candidate-root-build";
import {
	assertVerifyCopy,
	guardedOpen,
	unpackSignedTar,
	VERIFY_IDENTIFIER,
} from "../scripts/rebuild/lib/capture-input";

const root = join(import.meta.dir, "..");

function fixtureApp(
	dir: string,
	identifier: string,
	executable: string,
	commit = "abc1234",
): string {
	const app = join(dir, "YEN.app");
	mkdirSync(join(app, "Contents/MacOS"), { recursive: true });
	writeFileSync(join(app, "Contents/MacOS", executable), "#!/bin/sh\n");
	writeFileSync(
		join(app, "Contents/Info.plist"),
		`<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>CFBundleIdentifier</key><string>${identifier}</string>
<key>CFBundleExecutable</key><string>${executable}</string>
<key>YENCommit</key><string>${commit}</string>
</dict></plist>
`,
	);
	return app;
}

function scratch(): string {
	return mkdtempSync(join(tmpdir(), "t277-"));
}

describe("the capture launches only a verify copy", () => {
	test("a bundle with the release identifier is refused", () => {
		const app = fixtureApp(scratch(), "com.yenchat.yen", "yen");
		expect(() => assertVerifyCopy(app)).toThrow("com.yenchat.yen");
	});

	test("a verify identifier without the renamed executable is refused", () => {
		const app = fixtureApp(scratch(), VERIFY_IDENTIFIER, "yen");
		expect(() => assertVerifyCopy(app)).toThrow("yenverify");
	});

	test("a verify copy passes", () => {
		const app = fixtureApp(scratch(), VERIFY_IDENTIFIER, "yenverify");
		expect(() => assertVerifyCopy(app)).not.toThrow();
	});

	test("a release-identifier bundle is refused before any open runs", () => {
		const app = fixtureApp(scratch(), "com.yenchat.yen", "yen");
		const calls: string[][] = [];
		expect(() =>
			guardedOpen(app, ["/usr/bin/open", "-g", "-n", "-a", app], (argv) =>
				calls.push(argv),
			),
		).toThrow();
		expect(calls).toEqual([]);
	});

	test("open runs once for a verify copy, and only when -a names that copy", () => {
		const app = fixtureApp(scratch(), VERIFY_IDENTIFIER, "yenverify");
		const other = fixtureApp(scratch(), "com.yenchat.yen", "yen");
		const calls: string[][] = [];
		const argv = ["/usr/bin/open", "-g", "-n", "-a", app, "--env", "A=1"];
		guardedOpen(app, argv, (a) => calls.push(a));
		expect(calls).toEqual([argv]);
		expect(() =>
			guardedOpen(app, ["/usr/bin/open", "-g", "-a", other], (a) =>
				calls.push(a),
			),
		).toThrow("-a");
		expect(calls.length).toBe(1);
	});
});

describe("the signed tar is the copy the receipt names", () => {
	function tarOf(app: string, dir: string): string {
		const tar = join(dir, "YEN-signed.tar");
		const r = spawnSync("/usr/bin/tar", [
			"-cf",
			tar,
			"-C",
			join(app, ".."),
			"YEN.app",
		]);
		expect(r.status).toBe(0);
		return tar;
	}
	function build(
		app: string,
		tar: string,
		over: Partial<CandidateIdentity> = {},
	): CandidateIdentity {
		return {
			tar_sha256: sha256(readFileSync(tar)),
			manifest_sha256: sha256(canonicalJson(bundleManifest(app))),
			executable_sha256: "",
			commit: "abc1234ffffffffffffffffffffffffffffffff",
			host_inputs: { files: 3, sha256: "sha256:aa" },
			info_commit: "abc1234",
			...over,
		};
	}
	const inputs = { files: 3, sha256: "sha256:aa" };

	test("a matching tar unpacks and names its digests and commit", () => {
		const dir = scratch();
		const app = fixtureApp(join(dir, "src"), "com.yenchat.yen", "yen");
		const tar = tarOf(app, dir);
		const b = build(app, tar);
		const out = unpackSignedTar(tar, join(dir, "work"), b, inputs);
		expect(
			readFileSync(join(out.app, "Contents/Info.plist"), "utf8"),
		).toContain("abc1234");
		expect(out.source).toEqual({
			kind: "signed-tar",
			manifest_sha256: b.manifest_sha256,
			tar_sha256: b.tar_sha256,
			yen_commit: "abc1234",
		});
	});

	test("another tar, other host inputs, another bundle or another commit is refused", () => {
		const dir = scratch();
		const app = fixtureApp(join(dir, "src"), "com.yenchat.yen", "yen");
		const tar = tarOf(app, dir);
		const work = join(dir, "work");
		expect(() =>
			unpackSignedTar(
				tar,
				work,
				build(app, tar, { tar_sha256: "0".repeat(64) }),
				inputs,
			),
		).toThrow("receipt");
		expect(() =>
			unpackSignedTar(tar, work, build(app, tar), {
				files: 3,
				sha256: "sha256:bb",
			}),
		).toThrow("host inputs");
		expect(() =>
			unpackSignedTar(
				tar,
				work,
				build(app, tar, { manifest_sha256: "0".repeat(64) }),
				inputs,
			),
		).toThrow("bundle");
		expect(() =>
			unpackSignedTar(
				tar,
				work,
				build(app, tar, { info_commit: "fffffff" }),
				inputs,
			),
		).toThrow("YENCommit");
	});
});

describe("04-capture-runtime.ts", () => {
	const source = readFileSync(
		join(root, "scripts/rebuild/04-capture-runtime.ts"),
		"utf8",
	);
	const main = source.slice(source.indexOf("function supervisedChild("));
	const capture = source.slice(
		source.indexOf("function captureRun("),
		source.indexOf("function main()"),
	);
	const launch = source.slice(
		source.indexOf("function launch("),
		source.indexOf("function frontApp("),
	);

	test("main always makes the verify copy, with or without --app or --tar", () => {
		expect(capture).toContain("makeVerifyCopy(work, zigOutApp,");
		expect(source).not.toMatch(/\?\s*realpathSync\(zigOutApp\)/);
		expect(main).toContain("captureRun(work)");
	});

	test("launch opens only through the verify-copy guard", () => {
		expect(launch.replace(/\s+/g, "")).toContain("guardedOpen(app,[");
		expect(launch).not.toMatch(/mustRun\("\/usr\/bin\/env"/);
	});

	// The cleanup order, its independence and its run after a signal or an
	// unfinished child are proven by running them in
	// tests/279-capture-cleanup-fixes.test.ts.
});
