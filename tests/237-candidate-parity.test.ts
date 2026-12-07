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
import type { Snapshot } from "../scripts/rebuild/57-host-bundle";
import { readRecords } from "../scripts/rebuild/lib/app-replies-compare";
import {
	PARITY_BUNDLE,
	PARITY_CAUSES,
	type ParityBundle,
	type ParityReceipt,
	SNAPSHOT_FILE,
} from "../scripts/rebuild/lib/candidate-parity";
import {
	type BundleInput,
	bundleJudgment,
	readProbeRecords,
} from "../scripts/rebuild/lib/candidate-parity-check";
import {
	GUEST_CAUSES,
	GUEST_REFERENCES,
	type GuestRecord,
	type GuestReferences,
	guestJudgment,
} from "../scripts/rebuild/lib/candidate-parity-guest";
import {
	bundleManifest,
	CANDIDATE_RECORD,
} from "../scripts/rebuild/lib/candidate-root-build";
import { readShellProbes } from "../scripts/rebuild/lib/guest-backing";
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
/** The tree's host inputs, read once: each read hashes every host input. */
const NOW = hostInputs(ROOT);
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
		host_inputs: NOW,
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
		const built = builtFromTar(ROOT, tar, scratch, receipt, NOW);
		expect(built.record).toMatchObject({
			bundle_id: "com.yenchat.yen",
			commit: "abc1234",
			fix_literals: FIX_LITERALS.length,
			host_inputs: NOW,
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
			builtFromTar(
				ROOT,
				tar,
				join(temp, "other-manifest-scratch"),
				receipt,
				NOW,
			),
		).toThrow(/not the bundle the candidate receipt names/);
	});

	test("refuses a receipt built from other host inputs than the tree's", () => {
		const { tar, app } = fakeTar("other-inputs");
		const receipt = receiptFor(app, (r) => {
			r.host_inputs = { files: 1, sha256: `sha256:${"0".repeat(64)}` };
		});
		expect(() =>
			builtFromTar(ROOT, tar, join(temp, "other-inputs-scratch"), receipt, NOW),
		).toThrow(/other host inputs/);
	});

	test("refuses a tar that holds anything beside YEN.app", () => {
		const { tar, app } = fakeTar("extra", FIX_LITERALS, "stray.txt");
		expect(() =>
			builtFromTar(
				ROOT,
				tar,
				join(temp, "extra-scratch"),
				receiptFor(app),
				NOW,
			),
		).toThrow(/holds stray.txt beside YEN.app/);
	});

	test("refuses an executable without the developer-tools check", () => {
		const { tar, app } = fakeTar("nofix", FIX_LITERALS.slice(1));
		expect(() =>
			builtFromTar(
				ROOT,
				tar,
				join(temp, "nofix-scratch"),
				receiptFor(app),
				NOW,
			),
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
				NOW,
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

// ------------------------------------------------ the committed records' rules

function readJson<T>(path: string): T {
	return JSON.parse(readFileSync(join(ROOT, path), "utf8")) as T;
}

function clone<T>(value: T): T {
	return JSON.parse(JSON.stringify(value)) as T;
}

function bundleInput(edit?: (i: BundleInput) => void): BundleInput {
	const input: BundleInput = {
		receipt: readJson<ParityReceipt>(CANDIDATE_RECORD),
		current: NOW,
		bundle: readJson<ParityBundle>(PARITY_BUNDLE),
		snapshot: readJson<Snapshot>(SNAPSHOT_FILE),
	};
	edit?.(input);
	return input;
}

describe("the bundle comparison holds only for the receipt's bundle and shown causes", () => {
	test("the committed records compare with no finding, and every difference has a cause", () => {
		const j = bundleJudgment(bundleInput());
		expect(j.findings).toEqual([]);
		expect(j.paths).toBe(484);
		expect(j.assigned.length).toBeGreaterThan(0);
	});

	test("a parity record of another manifest or no tar fails", () => {
		const j = bundleJudgment(
			bundleInput((i) => {
				i.bundle.manifest_sha256 = "0".repeat(64);
				i.bundle.tar_sha256 = "";
			}),
		);
		expect(j.findings).toContain(
			"the parity record is of another manifest than root.json names",
		);
		expect(j.findings).toContain("the parity record names no tar digest");
	});

	test("an entry whose raw digest is not root.json's fails", () => {
		const j = bundleJudgment(
			bundleInput((i) => {
				const e = i.bundle.entries.find(
					(x) => x.path === "Contents/Resources/Assets.car",
				);
				if (e) e.sha256 = "0".repeat(64);
			}),
		);
		expect(j.findings).toContain(
			"Contents/Resources/Assets.car: another digest than root.json's",
		);
	});

	test("a candidate built from other host inputs than the tree's fails", () => {
		const j = bundleJudgment(
			bundleInput((i) => {
				i.current = {
					files: i.current.files,
					sha256: `sha256:${"0".repeat(64)}`,
				};
			}),
		);
		expect(j.findings).toEqual([
			"root.json's candidate was built from other host inputs than this tree holds",
		]);
	});

	test("a bundle or a Mach-O file whose recorded signature is not ad hoc fails", () => {
		const executable = bundleJudgment(
			bundleInput((i) => {
				i.bundle.facts.signatures["Contents/MacOS/yen"] = "Developer ID";
			}),
		);
		// The executable's difference has the debug-map cause, so no cause reads its signature.
		expect(executable.findings).toEqual([
			"Contents/MacOS/yen: the candidate's signature is Developer ID, not ad hoc",
		]);
		const whole = bundleJudgment(
			bundleInput((i) => {
				i.bundle.facts.signatures["."] = "Developer ID";
			}),
		);
		expect(whole.findings).toEqual([
			"the bundle: the candidate's signature is Developer ID, not ad hoc",
		]);
		const unread = bundleJudgment(
			bundleInput((i) => {
				i.bundle.facts.signatures = { ".": "adhoc" };
			}),
		);
		expect(unread.findings).toContain(
			"Contents/MacOS/yen: the candidate's signature is unread, not ad hoc",
		);
	});

	test("a difference with no cause fails", () => {
		const causes = PARITY_CAUSES.filter((c) => c.id !== "build-commit");
		const j = bundleJudgment(bundleInput(), causes);
		expect(j.findings).toEqual([
			"plist:Contents/Info.plist#YENCommit Contents/Info.plist: a difference with no cause",
		]);
	});

	test("a cause that explains no difference fails", () => {
		const j = bundleJudgment(
			bundleInput((i) => {
				const host = i.snapshot.host.find(
					(x) => x.path === "Contents/Resources/Assets.car",
				);
				const cand = i.bundle.entries.find(
					(x) => x.path === "Contents/Resources/Assets.car",
				);
				if (host && cand) host.sha256 = cand.sha256;
			}),
		);
		expect(j.findings).toEqual(["catalog-build-time: explains no difference"]);
	});

	test("a cause whose fact does not hold fails", () => {
		const j = bundleJudgment(
			bundleInput((i) => {
				const m = i.bundle.facts.debug_maps["Contents/MacOS/yen"];
				if (m) m.under_root = m.entries - 1;
			}),
		);
		expect(j.findings).toEqual([
			"Contents/MacOS/yen: cause debug-map-root does not hold: the debug map does not name one root folder",
		]);
		const commit = bundleJudgment(
			bundleInput((i) => {
				i.bundle.facts.info_commit = i.snapshot.built_at.host;
			}),
		);
		expect(commit.findings.join("\n")).toContain(
			"cause build-commit does not hold",
		);
	});
});

describe("the guest comparison holds only for finished candidate probes with shown causes", () => {
	const all = readProbeRecords(ROOT);
	const receipt = readJson<ParityReceipt>(CANDIDATE_RECORD);
	const bundle = readJson<ParityBundle>(PARITY_BUNDLE);
	const gatekeeper = GUEST_CAUSES.filter((c) => c.id === "gatekeeper-ad-hoc");
	/** These fixtures hold the home probe alone. */
	const HOME: GuestReferences = Object.fromEntries(
		Object.entries(GUEST_REFERENCES).filter(([probe]) => probe === "app-home"),
	);

	/** The candidate's home probe and its two references, with an edit to the candidate's record. */
	function records(edit?: (r: Record<string, unknown>) => void): GuestRecord[] {
		const picked = all
			.filter((g) =>
				["cp-app-home", "gs-app-home", "sg-built-home"].includes(g.name),
			)
			.map(clone);
		const cand = picked.find((g) => g.name === "cp-app-home");
		if (cand && edit) {
			edit(cand.record);
			cand.text = JSON.stringify(cand.record);
		}
		return picked;
	}

	function judge(rs: GuestRecord[], causes = gatekeeper): string[] {
		return guestJudgment({
			receipt,
			bundle,
			records: rs,
			forbid: ["fixtureuser", "fixturehost"],
			causes,
			references: HOME,
		}).findings;
	}

	test("the committed home probe compares with no finding", () => {
		expect(judge(records())).toEqual([]);
	});

	test("no candidate record fails", () => {
		expect(
			judge(
				records().filter((g) => !g.name.startsWith("cp-")),
				[],
			),
		).toEqual(["app-home: no candidate record"]);
	});

	test("a record of another tar than the parity record's fails", () => {
		const rs = records((r) => {
			const built = r.built as { candidate: { tar_sha256: string } };
			built.candidate.tar_sha256 = "0".repeat(64);
		});
		expect(judge(rs)).toEqual([
			"rebuild/guest/probes/cp-app-home.json: not a probe of the candidate (digest)",
		]);
	});

	test("a probe that did not finish fails", () => {
		const rs = records((r) => {
			(r.cleanup as { deleted: boolean }).deleted = false;
		});
		expect(judge(rs)).toEqual([
			"rebuild/guest/probes/cp-app-home.json: the probe did not finish",
		]);
	});

	test("a private token in the record or inside a reply's bytes fails", () => {
		const plain = records((r) => {
			r.note = "ran on fixturehost";
		});
		expect(judge(plain)).toEqual([
			"rebuild/guest/probes/cp-app-home.json: forbidden name",
		]);
		const hidden = records((r) => {
			r.replies = {
				outcomes: {
					xtversion: {
						replies: [Buffer.from("fixturehost", "latin1").toString("hex")],
					},
				},
			};
		});
		const findings = judge(hidden);
		// The record holds the reply as hex; only the decoded bytes name the host.
		expect(
			JSON.stringify(hidden.find((g) => g.name === "cp-app-home")?.record),
		).not.toContain("fixturehost");
		expect(findings).toContain(
			"rebuild/guest/probes/cp-app-home.json: forbidden name",
		);
		expect(findings.some((f) => f.includes("did not finish"))).toBe(true);
	});

	test("a difference with no cause fails, and a cause whose fact fails is refused", () => {
		const windows = records((r) => {
			(r.app as { windows: number }).windows = 2;
		});
		// The release record of this probe holds no window count, so only the built one compares.
		expect(judge(windows)).toEqual([
			"app-home windows against the built: a difference with no cause",
		]);
		const signed = records((r) => {
			(r.app as { signature: string }).signature = "other";
		});
		expect(judge(signed)).toEqual([
			"app-home gatekeeper against the release: cause gatekeeper-ad-hoc does not hold: the candidate is not an ad hoc bundle without quarantine that Gatekeeper rejects",
			"gatekeeper-ad-hoc: explains no difference",
		]);
	});

	test("a sessions-on record whose tree names no zmx daemon, or a sessions-off record whose tree names one, fails", () => {
		const off = records((r) => {
			r.sessions = { probe: "off", value: "0" };
		});
		expect(judge(off)).toContain(
			"rebuild/guest/probes/cp-app-home.json: sessions off, but the app's process tree names a zmx daemon",
		);
		const on = records((r) => {
			r.sessions = { probe: "on", value: "1" };
			(r.app as { tree: string }).tree = "login,zsh,zsh";
		});
		expect(judge(on)).toContain(
			"rebuild/guest/probes/cp-app-home.json: sessions on, but the app's process tree names no zmx daemon",
		);
	});

	test("a cause that explains no difference fails", () => {
		expect(judge(records(), GUEST_CAUSES).join("\n")).toContain(
			"developer-tools-check: explains no difference",
		);
	});

	test("a missing reference or another guest system fails", () => {
		expect(judge(records().filter((g) => g.name !== "sg-built-home"))).toEqual([
			"app-home: the built record sg-built-home is missing",
		]);
		const other = records((r) => {
			const steps = r.steps as {
				name: string;
				markers: Record<string, string>;
			}[];
			const id = steps.find((s) => s.name === "identify");
			if (id) id.markers.build = "00A000";
		});
		expect(judge(other)).toEqual([
			"rebuild/guest/probes/cp-app-home.json: not the guest system of rebuild/guest/probes/gs-app-home.json",
			"rebuild/guest/probes/cp-app-home.json: not the guest system of rebuild/guest/probes/sg-built-home.json",
		]);
	});
});

describe("the shell probes take the candidate's tar, and the release readers keep their counts", () => {
	function run(probe: string, built: string): string {
		return spawnSync(
			process.execPath,
			[
				join(ROOT, "scripts/rebuild/28-guest-run.ts"),
				"--forbid",
				"fixtureuser,fixturehost",
				"--run-id",
				"t-candidate-shell",
				"--built",
				built,
				"--probe",
				probe,
			],
			{
				encoding: "utf8",
				env: { NODE_ENV: "test", PATH: process.env.PATH ?? "/usr/bin:/bin" },
			},
		).stderr;
	}

	test("a shell probe accepts the candidate's tar and refuses a work folder", () => {
		const tar = join(temp, "shell-flag.tar");
		writeFileSync(tar, "");
		for (const probe of ["app-shell-off", "app-shell-on"]) {
			const stderr = run(probe, tar);
			expect(stderr).not.toContain("--built applies");
			expect(stderr).toContain("--ssh must be");
			expect(run(probe, join(temp, "no-work"))).toContain(
				"--built applies to an app probe only",
			);
		}
	});

	test("a built shell record beside the two release records changes no count of 29's reader", () => {
		const root = join(temp, "shell-root");
		const dir = join(root, "rebuild/guest/probes");
		mkdirSync(dir, { recursive: true });
		const release = (id: string, probe: string) => ({
			id,
			probe,
			app: { source: "release", version: "1.313" },
		});
		writeFileSync(
			join(dir, "sh-off.json"),
			JSON.stringify(release("sh-off", "app-shell-off")),
		);
		writeFileSync(
			join(dir, "sh-on.json"),
			JSON.stringify(release("sh-on", "app-shell-on")),
		);
		const before = readShellProbes(root).map((p) => p.id);
		writeFileSync(
			join(dir, "cp-shell-off.json"),
			JSON.stringify({
				id: "cp-shell-off",
				probe: "app-shell-off",
				app: { source: "built", version: "1.313" },
				built: { candidate: { tar_sha256: "c".repeat(64) } },
			}),
		);
		expect(readShellProbes(root).map((p) => p.id)).toEqual(before);
		expect(before).toEqual(["sh-off", "sh-on"]);
	});
});

describe("every declared probe has one candidate record that holds its reference's facts", () => {
	const all = readProbeRecords(ROOT);
	const receipt = readJson<ParityReceipt>(CANDIDATE_RECORD);
	const bundle = readJson<ParityBundle>(PARITY_BUNDLE);

	/** Every committed record, with an edit to one candidate record. */
	function committed(
		name?: string,
		edit?: (r: Record<string, unknown>) => void,
	): GuestRecord[] {
		const records = all.map(clone);
		const picked = records.find((g) => g.name === name);
		if (name && !picked) throw new Error(`no record ${name}`);
		if (picked && edit) {
			edit(picked.record);
			picked.text = JSON.stringify(picked.record);
		}
		return records;
	}

	function judge(records: GuestRecord[]): string[] {
		return guestJudgment({
			receipt,
			bundle,
			records,
			forbid: ["fixtureuser", "fixturehost"],
		}).findings;
	}

	test("the committed records give no finding", () => {
		expect(judge(committed())).toEqual([]);
	});

	test("a declared probe with no candidate record, or with two, fails", () => {
		expect(
			judge(committed().filter((g) => g.name !== "cp-replies-on")),
		).toEqual(["app-replies-on: no candidate record"]);
		const twin = committed().find((g) => g.name === "cp-app-home");
		if (!twin) throw new Error("no home record");
		twin.name = "cp-app-home-2";
		twin.path = "rebuild/guest/probes/cp-app-home-2.json";
		expect(judge([...committed(), twin])).toEqual([
			"app-home: 2 candidate records",
		]);
	});

	test("a candidate record without a fact its reference holds fails", () => {
		const noShell = committed("cp-shell-off", (r) => {
			r.shell = undefined;
		});
		expect(judge(noShell)).toContain(
			"app-shell-off shell:login against the release: the candidate record does not hold it",
		);
		const noReplies = committed("cp-replies-off", (r) => {
			r.replies = undefined;
		});
		expect(judge(noReplies)).toContain(
			"app-replies-off reply:color-background against the release: the candidate record does not hold it",
		);
		const noPaneShell = committed("cp-shell-on", (r) => {
			(r.app as Record<string, unknown>).pane_shell = undefined;
		});
		expect(judge(noPaneShell)).toEqual([
			"app-shell-on pane_shell against the release: the candidate record does not hold it",
		]);
	});
});
