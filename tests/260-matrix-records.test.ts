import { describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PANE_EPV_JUDGES } from "../scripts/rebuild/104-guest-pane-contracts";
import { WATCH_JUDGES } from "../scripts/rebuild/105-guest-telemetry-watch";
import { SD_JUDGES } from "../scripts/rebuild/106-guest-session-dir";
import { setRows, writeOrCheck } from "../scripts/rebuild/lib/exit-data";
import { EPV_JUDGES } from "../scripts/rebuild/lib/guest-sessions-epv";
import * as matrixRecords from "../scripts/rebuild/lib/matrix-records";
import {
	type MatrixRecords,
	RECORD_JUDGES,
	readMatrixRecords,
	recordFindingsOf,
} from "../scripts/rebuild/lib/matrix-records";
import { RUNTIME_CAPTURE_JUDGES } from "../scripts/rebuild/lib/runtime-capture-judges";

// The matrix rows that a record of the candidate answers (_docs/16-rebuild.md →
// Offline rows): each judge finds the contract in the committed
// records, and one changed fact fails its own row only.

const ROOT = join(import.meta.dir, "..");
const committed = readMatrixRecords(ROOT);

/** The findings after one change to a copy of the records. */
function after(change: (r: MatrixRecords) => void): string[] {
	const r = structuredClone(committed);
	change(r);
	return recordFindingsOf(r);
}
const code = (r: MatrixRecords, path: string) =>
	r.machos.find((e) => e.path === path) as { archs: string[] };
const app = (r: MatrixRecords) =>
	r.signed.find((i) => i.path === "")?.entitlements as Record<string, string>;

test("the committed records hold each contract", () => {
	expect(Object.keys(RECORD_JUDGES).length).toBeGreaterThan(0);
	expect(recordFindingsOf(committed)).toEqual([]);
	expect(committed.archExempt).toHaveLength(5);
});

describe("the bundle", () => {
	test("fails on a second architecture without an exemption and on an exemption nobody needs", () => {
		expect(
			after((r) => {
				code(r, "Contents/MacOS/yen").archs = ["arm64", "x86_64"];
				code(r, "Contents/Resources/bin/zmx").archs = ["x86_64"];
				r.archExempt.push("Contents/Resources/bin/yazi");
			}),
		).toEqual([
			"IAC-bundle-arm64-only: Contents/Resources/bin/zmx has no arm64 code",
			"IAC-bundle-arm64-only: Contents/MacOS/yen is not arm64-only and has no exemption",
			"IAC-bundle-arm64-only: Contents/Resources/bin/zmx is not arm64-only and has no exemption",
			"IAC-bundle-arm64-only: Contents/Resources/bin/yazi is exempt and needs no exemption",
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

describe("the shell resources of the engine", () => {
	const AU = "rebuild/guest/automation/au-shell-candidate-1.json";
	const terminfo = (r: MatrixRecords, path: string) =>
		matrixRecords.terminfoOf(r).find((t) => t.path === path) as {
			tar: string;
			values: Record<string, string>;
		};

	test("fails when a resource folder ships no file", () => {
		expect(
			after((r) => {
				r.manifest = r.manifest.filter(
					(e) => !e.path.startsWith("Contents/Resources/fish/"),
				);
			}),
		).toEqual(["IAC-engine-shell-resources: no file ships under fish"]);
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
	const gate = (r: MatrixRecords, id: string) =>
		r.gates.find((g) => g.id === id) as { result: string };

	test("are written by this judge alone", () => {
		const written = Object.keys(matrixRecords.RECORD_ROWS).sort();
		expect(written).toEqual([
			"EPV-artifact-fingerprints",
			"IAC-bundle-arm64-only",
			"IAC-bundle-entitlements",
			"IAC-engine-shell-resources",
		]);
		for (const id of written) expect(RECORD_JUDGES[id]).toBeDefined();
		for (const other of [
			RUNTIME_CAPTURE_JUDGES,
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
				"rebuild/build/candidate/audit.json, scripts/lib/bundle-arch-policy.sh",
			),
		);
		expect(rows.get("IAC-bundle-entitlements")).toMatchObject(
			pass(
				"rebuild/build/candidate/signed.json, rebuild/captures/release-signatures.json",
			),
		);
		expect(rows.get("IAC-engine-shell-resources")).toMatchObject(
			pass(
				"rebuild/build/candidate/root.json, rebuild/build/candidate/signed.json, rebuild/guest/automation/au-shell-candidate-1.json, rebuild/guest/automation/au-shell-candidate-2.json, rebuild/guest/automation/au-shell-candidate-3.json",
			),
		);
	});

	test("the fingerprint row passes on the scan of the candidate and its control", () => {
		expect(rowsOf(committed).get("EPV-artifact-fingerprints")).toMatchObject({
			status: "pass",
			evidence: "executed",
			candidate_evidence: "rebuild/rows/candidate-gates.jsonl",
		});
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
					code(r, "Contents/MacOS/yen").archs = ["arm64", "x86_64"];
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
				["IAC-engine-shell-resources"],
				(r) => {
					r.manifest = r.manifest.filter(
						(e) => !e.path.startsWith("Contents/Resources/fish/"),
					);
				},
				"no file ships under fish",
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

test("a generator writes into the tree that it compared", () => {
	const tree = mkdtempSync(join(tmpdir(), "yen-260-"));
	const name = "yen-260-output.json";
	try {
		expect(writeOrCheck(tree, [[name, "{}\n"]], true)).toBe(1);
		expect(existsSync(join(tree, name))).toBe(false);
		expect(writeOrCheck(tree, [[name, "{}\n"]], false)).toBe(1);
		expect(existsSync(join(tree, name))).toBe(true);
		expect(writeOrCheck(tree, [[name, "{}\n"]], true)).toBe(0);
	} finally {
		rmSync(tree, { recursive: true, force: true });
		rmSync(join(ROOT, name), { force: true });
	}
});
