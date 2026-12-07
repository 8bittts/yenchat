import { afterAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
	existsSync,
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
import { readRecords } from "../scripts/rebuild/lib/app-replies-compare";
import { bundleManifest } from "../scripts/rebuild/lib/candidate-root-build";
import {
	builtFromTar,
	FIX_LITERALS,
	type TarReceipt,
} from "../scripts/rebuild/lib/guest-built";
import { hostInputs } from "../scripts/rebuild/lib/host-inputs";

// Candidate parity (`_docs/16-rebuild.md` → Clean-root builds and maps →
// Candidate root → Candidate parity): the candidate clean root's bundle,
// kept as a tar, is compared offline with the checkout-built host snapshot
// and installed in the guest through the built-app path. These tests break
// each rule on a small fixture.

const ROOT = join(import.meta.dir, "..");
const temp = mkdtempSync(join(tmpdir(), "yen-237-"));
afterAll(() => rmSync(temp, { recursive: true, force: true }));

/** A small app bundle with the keys the built-app path reads, packed as a plain tar. */
function fakeTar(
	name: string,
	literals: string[] = FIX_LITERALS,
	extra?: string,
): { tar: string; app: string } {
	const dir = join(temp, `${name}-src`);
	const app = join(dir, "YEN.app");
	mkdirSync(join(app, "Contents/MacOS"), { recursive: true });
	writeFileSync(
		join(app, "Contents/Info.plist"),
		`<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
<key>CFBundleExecutable</key><string>yen</string>
<key>CFBundleIdentifier</key><string>com.yenchat.yen</string>
<key>CFBundleShortVersionString</key><string>1.313</string>
<key>YENCommit</key><string>abc1234</string>
</dict></plist>
`,
	);
	writeFileSync(
		join(app, "Contents/MacOS/yen"),
		`\0head\0${literals.join("\0")}\0tail`,
	);
	if (extra) writeFileSync(join(dir, extra), "x");
	const tar = join(temp, `${name}.tar`);
	const r = spawnSync(
		"/usr/bin/tar",
		["--no-mac-metadata", "-cf", tar, "-C", dir, ...readdirSync(dir).sort()],
		{ env: { COPYFILE_DISABLE: "1", NODE_ENV: "test", PATH: "/usr/bin:/bin" } },
	);
	if (r.status !== 0) throw new Error("fixture tar failed");
	return { tar, app };
}

function receiptFor(app: string, edit?: (r: TarReceipt) => void): TarReceipt {
	const receipt: TarReceipt = {
		commit: "abc1234000000000000000000000000000000000",
		host_inputs: hostInputs(ROOT),
		bundle: {
			manifest_sha256: sha256(canonicalJson(bundleManifest(app))),
		},
	};
	edit?.(receipt);
	return receipt;
}

describe("the built-app path takes the candidate bundle from a verified tar", () => {
	test("a tar whose bundle is the receipt's is packed and recorded with both digests", () => {
		const { tar, app } = fakeTar("good");
		const receipt = receiptFor(app);
		const scratch = join(temp, "good-scratch");
		const built = builtFromTar(ROOT, tar, scratch, receipt);
		expect(built.record).toMatchObject({
			bundle_id: "com.yenchat.yen",
			commit: "abc1234",
			fix_literals: FIX_LITERALS.length,
			host_inputs: hostInputs(ROOT),
			version: "1.313",
			candidate: {
				commit: receipt.commit,
				manifest_sha256: receipt.bundle.manifest_sha256,
				tar_sha256: sha256(readFileSync(tar)),
			},
		});
		expect(built.record.archive_sha256).toBe(sha256(built.archive));
		const listed = spawnSync("tar", ["-tzf", join(scratch, "built-app.tgz")], {
			encoding: "utf8",
		});
		expect(listed.stdout).toContain("YEN.app/Contents/MacOS/yen");
		// The unpacked copy does not stay in scratch.
		expect(readdirSync(scratch).filter((n) => n.startsWith("unpack"))).toEqual(
			[],
		);
	});

	test("refuses a tar whose bundle is not the one the receipt names", () => {
		const { tar, app } = fakeTar("other-manifest");
		const receipt = receiptFor(app, (r) => {
			r.bundle.manifest_sha256 = "0".repeat(64);
		});
		expect(() =>
			builtFromTar(ROOT, tar, join(temp, "other-manifest-scratch"), receipt),
		).toThrow(/not the bundle the candidate receipt names/);
	});

	test("refuses a receipt built from other host inputs than the tree's", () => {
		const { tar, app } = fakeTar("other-inputs");
		const receipt = receiptFor(app, (r) => {
			r.host_inputs = { files: 1, sha256: `sha256:${"0".repeat(64)}` };
		});
		expect(() =>
			builtFromTar(ROOT, tar, join(temp, "other-inputs-scratch"), receipt),
		).toThrow(/other host inputs/);
	});

	test("refuses a tar that holds anything beside YEN.app", () => {
		const { tar, app } = fakeTar("extra", FIX_LITERALS, "stray.txt");
		expect(() =>
			builtFromTar(ROOT, tar, join(temp, "extra-scratch"), receiptFor(app)),
		).toThrow(/holds stray.txt beside YEN.app/);
	});

	test("refuses an executable without the developer-tools check", () => {
		const { tar, app } = fakeTar("nofix", FIX_LITERALS.slice(1));
		expect(() =>
			builtFromTar(ROOT, tar, join(temp, "nofix-scratch"), receiptFor(app)),
		).toThrow(/not built from the fix/);
	});

	test("refuses a missing tar", () => {
		const { app } = fakeTar("missing");
		expect(() =>
			builtFromTar(
				ROOT,
				join(temp, "absent.tar"),
				join(temp, "missing-scratch"),
				receiptFor(app),
			),
		).toThrow(/no such tar/);
		expect(existsSync(join(temp, "missing-scratch", "built-app.tgz"))).toBe(
			false,
		);
	});
});

describe("the reply probes take the candidate's tar", () => {
	function run(
		probe: string,
		built: string,
	): { status: number | null; stderr: string } {
		// No `--ssh` target: every mode stops on its arguments, before any host.
		return spawnSync(
			process.execPath,
			[
				join(ROOT, "scripts/rebuild/28-guest-run.ts"),
				"--forbid",
				"fixtureuser,fixturehost",
				"--run-id",
				"t-candidate-flag",
				"--built",
				built,
				"--probe",
				probe,
			],
			{
				encoding: "utf8",
				env: { NODE_ENV: "test", PATH: process.env.PATH ?? "/usr/bin:/bin" },
			},
		);
	}

	test("a reply probe accepts --built, and a mode that installs the release still refuses it", () => {
		const tar = join(temp, "flag.tar");
		writeFileSync(tar, "");
		for (const probe of ["app-replies-off", "app-replies-on", "app-home"]) {
			const result = run(probe, tar);
			expect(result.status).not.toBe(0);
			expect(result.stderr).not.toContain("--built applies");
			expect(result.stderr).toContain("--ssh must be");
		}
		const control = run("control", tar);
		expect(control.stderr).toContain("--built applies to an app probe only");
		// A work folder's build names no candidate, so a reply probe refuses it.
		const folder = run("app-replies-off", join(temp, "no-work"));
		expect(folder.stderr).toContain("--built applies to an app probe only");
	});

	test("a reply record that names the candidate it ran is not a reference record of 96", () => {
		const root = join(temp, "replies-root");
		const dir = join(root, "rebuild/guest/probes");
		mkdirSync(dir, { recursive: true });
		const release = {
			id: "x-off",
			probe: "app-replies-off",
			app: { source: "release" },
		};
		const candidate = {
			id: "cp-off",
			probe: "app-replies-off",
			app: { source: "built" },
			built: {
				candidate: {
					commit: "a".repeat(40),
					manifest_sha256: "b".repeat(64),
					tar_sha256: "c".repeat(64),
				},
			},
		};
		writeFileSync(join(dir, "x-off.json"), JSON.stringify(release));
		writeFileSync(join(dir, "cp-off.json"), JSON.stringify(candidate));
		const records = readRecords(root);
		expect(records.off?.path).toBe("rebuild/guest/probes/x-off.json");
		expect(records.problems.join("\n")).not.toContain(
			"app-replies-off records",
		);
		// A built record that names no candidate still counts, and fails as no release.
		writeFileSync(
			join(dir, "cp-off.json"),
			JSON.stringify({ ...candidate, built: {} }),
		);
		expect(readRecords(root).problems).toContain(
			"2 committed app-replies-off records, not 1",
		);
	});
});
