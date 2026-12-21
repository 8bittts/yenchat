import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { PANE_EPV_JUDGES } from "../scripts/rebuild/104-guest-pane-contracts";
import { WATCH_JUDGES } from "../scripts/rebuild/105-guest-telemetry-watch";
import { SD_JUDGES } from "../scripts/rebuild/106-guest-session-dir";
import { setRows } from "../scripts/rebuild/lib/exit-data";
import { EPV_JUDGES } from "../scripts/rebuild/lib/guest-sessions-epv";
import * as matrixRecords from "../scripts/rebuild/lib/matrix-records";
import {
	type MatrixRecords,
	RECORD_JUDGES,
	readMatrixRecords,
	recordFindingsOf,
} from "../scripts/rebuild/lib/matrix-records";
import { RUNTIME_CAPTURE_ROW_SETS } from "../scripts/rebuild/lib/runtime-capture-judges";

// The matrix rows that a record of each build answers (_docs/16-rebuild.md →
// Offline rows on both builds): each judge finds the contract in the committed
// records, and one changed fact fails its own row only.

const ROOT = join(import.meta.dir, "..");
const committed = readMatrixRecords(ROOT);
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

describe("the shell resources of the engine", () => {
	const FISH = "Contents/Resources/fish/vendor_completions.d/yen.fish";
	const AU = "rebuild/guest/automation/au-shell-candidate-1.json";
	const terminfo = (r: MatrixRecords, path: string) =>
		matrixRecords.terminfoOf(r).find((t) => t.path === path) as {
			tar: string;
			values: Record<string, string>;
		};

	test("fails on a file name that is gone or new under a resource folder", () => {
		expect(
			after((r) => {
				r.manifest = r.manifest.filter((e) => e.path !== FISH);
				r.manifest.push({
					path: "Contents/Resources/zsh/site-functions/_extra",
					type: "file",
				});
			}).filter((f) => f.startsWith("IAC-engine-shell-resources:")),
		).toEqual([
			`IAC-engine-shell-resources: ${FISH} is missing or has another type`,
			"IAC-engine-shell-resources: Contents/Resources/zsh/site-functions/_extra is new",
		]);
	});

	test("fails when the release holds no path of a folder", () => {
		expect(
			after((r) => {
				r.release = r.release.filter(
					(e) => !e.path.startsWith("Contents/Resources/man"),
				);
			}),
		).toContain(
			"IAC-engine-shell-resources: no path of the release was read under man",
		);
	});

	test("fails when the candidate's terminfo entry did not resolve, resolved without it, or came from another build", () => {
		expect(
			after((r) => {
				const t = terminfo(r, AU);
				t.values["bash-init.terminfo"] = "1";
				t.values["zsh-init.terminfo-unset"] = "0";
				t.values["bash-plain.term"] = "xterm-256color";
				t.tar = "0".repeat(64);
			}).filter((f) => f.startsWith("IAC-engine-shell-resources:")),
		).toEqual([
			`IAC-engine-shell-resources: ${AU}: a run of another candidate tar`,
			`IAC-engine-shell-resources: ${AU}: bash-init: infocmp -x xterm-yen exited 1`,
			`IAC-engine-shell-resources: ${AU}: bash-plain: TERM is xterm-256color, not xterm-yen`,
			`IAC-engine-shell-resources: ${AU}: zsh-init: xterm-yen resolves without the app's TERMINFO`,
		]);
	});

	test("fails closed with no guest record of the terminfo entry", () => {
		expect(
			after((r) => {
				matrixRecords.terminfoOf(r).splice(0);
			}),
		).toContain(
			"IAC-engine-shell-resources: no guest record of the candidate's terminfo was read",
		);
	});
});

// The writer (`100-offline-matrix.ts` without `--check`): each row a record
// judges, and only those, takes its status from its judge; a finding keeps
// the row pending, and the committed file is then stale.
describe("the rows the records judge", () => {
	type Out = {
		status: string;
		evidence: string;
		candidate_evidence: string | null;
		notes: string;
	};
	const rowsOf = (r: MatrixRecords) => {
		const out = new Map<string, Out>();
		for (const [, text] of matrixRecords.recordRowWrites(ROOT, r))
			for (const line of text.trim().split("\n")) {
				const row = JSON.parse(line) as Out & { id: string };
				if (row.id in matrixRecords.RECORD_ROWS) out.set(row.id, row);
			}
		return out;
	};
	const MIC = "com.apple.security.device.audio-input";
	const FISH = "Contents/Resources/fish/vendor_completions.d/yen.fish";
	const gate = (r: MatrixRecords, id: string) =>
		r.gates.find((g) => g.id === id) as { result: string };

	test("are written by this judge alone", () => {
		const written = Object.keys(matrixRecords.RECORD_ROWS).sort();
		expect(written).toEqual([
			"EPV-artifact-fingerprints",
			"IAC-bundle-arm64-only",
			"IAC-bundle-entitlements",
			"IAC-bundle-plist",
			"IAC-bundle-structure",
			"IAC-engine-shell-resources",
		]);
		for (const id of written) expect(RECORD_JUDGES[id]).toBeDefined();
		// 13-runtime-capture-rows.ts writes the login-shell row.
		expect(written).not.toContain("ESS-login-shell-under-zmx");
		for (const other of [
			RUNTIME_CAPTURE_ROW_SETS,
			PANE_EPV_JUDGES,
			EPV_JUDGES,
			WATCH_JUDGES,
			SD_JUDGES,
		])
			expect(written.filter((id) => id in other)).toEqual([]);
		for (const id of written) {
			const set = matrixRecords.RECORD_ROWS[id]?.set as string;
			expect(setRows(ROOT, set).some((r) => r.id === id)).toBe(true);
		}
	});

	test("the committed row files hold what the judges give", () => {
		expect(matrixRecords.recordRowFindings(ROOT, committed)).toEqual([]);
		const writes = matrixRecords.recordRowWrites(ROOT, committed);
		expect(writes.map(([p]) => p).sort()).toEqual([
			"rebuild/rows/entry-privacy.jsonl",
			"rebuild/rows/inventory-acceptance.jsonl",
		]);
		for (const [path, text] of writes)
			expect(readFileSync(join(ROOT, path), "utf8")).toBe(text);
	});

	test("a row with no finding passes and names the records its judge read", () => {
		const rows = rowsOf(committed);
		const pass = (candidate_evidence: string) => ({
			status: "pass",
			evidence: "executed",
			candidate_evidence,
		});
		expect(rows.get("IAC-bundle-arm64-only")).toMatchObject(
			pass(
				"rebuild/build/candidate/parity-bundle.json, scripts/lib/bundle-arch-policy.sh",
			),
		);
		expect(rows.get("IAC-bundle-entitlements")).toMatchObject(
			pass(
				"rebuild/build/candidate/signed.json, rebuild/tracked/host-exit-runs.json",
			),
		);
		expect(rows.get("IAC-bundle-plist")).toMatchObject(
			pass(
				"rebuild/build/candidate/parity-bundle.json, rebuild/tracked/bundle-snapshot.json, rebuild/tracked/bundle-differences.json, rebuild/build/candidate/root.json",
			),
		);
		expect(rows.get("IAC-bundle-structure")).toMatchObject(
			pass(
				"rebuild/build/candidate/root.json, rebuild/captures/reference-artifact-files.jsonl",
			),
		);
		expect(rows.get("IAC-engine-shell-resources")).toMatchObject(
			pass(
				"rebuild/build/candidate/root.json, rebuild/captures/reference-artifact-files.jsonl, rebuild/build/candidate/signed.json, rebuild/guest/automation/au-shell-candidate-1.json, rebuild/guest/automation/au-shell-candidate-2.json, rebuild/guest/automation/au-shell-candidate-3.json",
			),
		);
	});

	test("the fingerprint row waits for the clause that no record answers", () => {
		const row = rowsOf(committed).get("EPV-artifact-fingerprints");
		expect(row).toMatchObject({
			status: "pending",
			evidence: "source-inspected",
			candidate_evidence: null,
		});
		expect(row?.notes).toStartWith("Pending: waits for ");
		expect(row?.notes).toContain("scripts/lib/fingerprint-allowlist.txt");
	});

	test("one broken fact keeps its own row pending and makes the committed file stale", () => {
		const cases: [string[], (r: MatrixRecords) => void, string][] = [
			[
				["EPV-artifact-fingerprints"],
				(r) => {
					gate(r, "CGT-property.fingerprints").result = "fail";
				},
				"the scan did not pass on the candidate",
			],
			[
				["IAC-bundle-arm64-only"],
				(r) => {
					code(r, "Contents/MacOS/yen").uuids = "arm64:A,x86_64:B";
				},
				"Contents/MacOS/yen is not arm64-only and has no exemption",
			],
			[
				["IAC-bundle-entitlements"],
				(r) => {
					Reflect.deleteProperty(app(r), MIC);
				},
				`${MIC} is missing or has another value`,
			],
			[
				["IAC-bundle-plist"],
				(r) => {
					keysOf(r).CFBundleIdentifier = "sha256:0";
				},
				"CFBundleIdentifier is missing or has another value",
			],
			[
				["IAC-bundle-structure"],
				(r) => {
					r.manifest = r.manifest.filter((e) => e.path !== CLI);
				},
				`${CLI} is missing or has another type`,
			],
			[
				["IAC-bundle-structure", "IAC-engine-shell-resources"],
				(r) => {
					r.manifest = r.manifest.filter((e) => e.path !== FISH);
				},
				`${FISH} is missing or has another type`,
			],
		];
		const before = rowsOf(committed);
		for (const [ids, change, finding] of cases) {
			const r = structuredClone(committed);
			change(r);
			const rows = rowsOf(r);
			for (const id of ids) {
				expect(rows.get(id)).toMatchObject({
					status: "pending",
					candidate_evidence: null,
				});
				expect(rows.get(id)?.notes).toContain(finding);
			}
			for (const [id, row] of rows)
				if (!ids.includes(id)) expect(row).toEqual(before.get(id) as Out);
			expect(matrixRecords.recordRowFindings(ROOT, r)).toContainEqual(
				expect.stringMatching(
					/^rebuild\/rows\/(entry-privacy|inventory-acceptance)\.jsonl is stale: run bun scripts\/rebuild\/100-offline-matrix\.ts$/,
				),
			);
		}
	});
});
