import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import {
	type MatrixRecords,
	RECORD_JUDGES,
	readMatrixRecords,
	recordFindingsOf,
} from "../scripts/rebuild/lib/matrix-records";

// The matrix rows that a record of each build answers (_docs/16-rebuild.md →
// Offline rows on both builds): each judge finds the contract in the committed
// records, and one changed fact fails its own row only.

const committed = readMatrixRecords(join(import.meta.dir, ".."));
const INFO = "Contents/Info.plist";
const CLI = "Contents/Resources/bin/yen";

/** The findings after one change to a copy of the records. */
function after(change: (r: MatrixRecords) => void): string[] {
	const r = structuredClone(committed);
	change(r);
	return recordFindingsOf(r);
}
const keysOf = (r: MatrixRecords) =>
	r.bundle.find((e) => e.path === INFO)?.plist_keys as Record<string, string>;
const code = (r: MatrixRecords, path: string) =>
	r.bundle.find((e) => e.path === path) as { uuids?: string };
const app = (r: MatrixRecords) =>
	r.signed.find((i) => i.path === "")?.entitlements as Record<string, string>;

test("the committed records hold each contract", () => {
	expect(Object.keys(RECORD_JUDGES).length).toBeGreaterThan(0);
	expect(recordFindingsOf(committed)).toEqual([]);
	expect(committed.release).toHaveLength(484);
	expect(committed.archExempt).toHaveLength(5);
});

describe("Info.plist", () => {
	test("fails on a changed, missing, new or returned key, and not on another commit", () => {
		expect(
			after((r) => {
				keysOf(r).CFBundleIdentifier = "sha256:0";
				Reflect.deleteProperty(keysOf(r), "NSMicrophoneUsageDescription");
				keysOf(r).NSCameraUsageDescription = "sha256:0";
				keysOf(r).GhosttyCommit = "sha256:0";
				keysOf(r).YENCommit = "sha256:0";
			}).sort(),
		).toEqual([
			"IAC-bundle-plist: CFBundleIdentifier is missing or has another value",
			"IAC-bundle-plist: GhosttyCommit is back",
			"IAC-bundle-plist: NSCameraUsageDescription is new",
			"IAC-bundle-plist: NSMicrophoneUsageDescription is missing or has another value",
		]);
	});

	test("fails when no key of the release was read", () => {
		expect(
			after((r) => {
				r.releaseKeys = {};
			}),
		).toContain("IAC-bundle-plist: no key of the release was read");
	});
});

describe("the bundle", () => {
	test("fails on a release path that is gone or has another type, and on a new one outside the themes", () => {
		expect(
			after((r) => {
				r.manifest = r.manifest.filter((e) => e.path !== CLI);
				const link = r.manifest.find((e) => e.type === "link");
				if (link) link.path = "Contents/Resources/yen/themes/a link";
				r.manifest.push({ path: "Contents/Resources/extra", type: "file" });
			}),
		).toEqual([
			expect.stringMatching(/Sparkle\.framework\/.* is missing or has another/),
			`IAC-bundle-structure: ${CLI} is missing or has another type`,
			"IAC-bundle-structure: Contents/Resources/extra is new",
		]);
	});

	test("fails on a second architecture without an exemption and on an exemption nobody needs", () => {
		expect(
			after((r) => {
				code(r, "Contents/MacOS/yen").uuids = "arm64:A,x86_64:B";
				code(r, "Contents/Resources/bin/rg").uuids = "x86_64:B";
				r.archExempt.push("Contents/Resources/bin/fd");
			}),
		).toEqual([
			"IAC-bundle-arm64-only: Contents/Resources/bin/rg has no arm64 code",
			"IAC-bundle-arm64-only: Contents/MacOS/yen is not arm64-only and has no exemption",
			"IAC-bundle-arm64-only: Contents/Resources/bin/rg is not arm64-only and has no exemption",
			"IAC-bundle-arm64-only: Contents/Resources/bin/fd is exempt and needs no exemption",
		]);
	});

	test("fails on an entitlement that is gone or new", () => {
		const CAMERA = "com.apple.security.device.camera";
		const MIC = "com.apple.security.device.audio-input";
		expect(
			after((r) => {
				Reflect.deleteProperty(app(r), MIC);
				app(r)[CAMERA] = "sha256:0";
			}),
		).toEqual([
			`IAC-bundle-entitlements: ${MIC} is missing or has another value`,
			`IAC-bundle-entitlements: ${CAMERA} is new`,
		]);
	});

	test("fails when the fingerprint scan did not pass or does not read the CLI", () => {
		const gate = (r: MatrixRecords, id: string) =>
			r.gates.find((g) => g.id === id) as { result: string };
		expect(
			after((r) => {
				gate(r, "CGT-property.fingerprints").result = "fail";
				gate(r, "CGT-control.name-in-cli").result = "passed";
			}),
		).toEqual([
			"EPV-artifact-fingerprints: the scan did not pass on the candidate",
			"EPV-artifact-fingerprints: the scan did not refuse the name in the bundled CLI",
		]);
	});
});

test("a persistent pane whose shell is no login shell fails, on either build", () => {
	expect(
		after((r) => {
			r.shells.candidate.shell.login = false;
			r.shells.release.shell.yen_precmd_loaded = false;
		}),
	).toEqual([
		"ESS-login-shell-under-zmx: the candidate's persistent pane: login is not true",
		"ESS-login-shell-under-zmx: the release's persistent pane: yen_precmd_loaded is not true",
	]);
});
