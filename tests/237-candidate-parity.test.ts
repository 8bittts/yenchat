import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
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
import type { SnapEntry, Snapshot } from "../scripts/rebuild/57-host-bundle";
import { readRecords } from "../scripts/rebuild/lib/app-replies-compare";
import type { AdmittedBuild } from "../scripts/rebuild/lib/candidate-builds";
import {
	catalogOf,
	debugMapOf,
	PARITY_BUNDLE,
	PARITY_CAUSES,
	type ParityBundle,
	type ParityReceipt,
	parityDifferences,
	SNAPSHOT_FILE,
} from "../scripts/rebuild/lib/candidate-parity";
import {
	type BundleInput,
	bundleJudgment,
	evaluateParity,
	parityWrites,
	readProbeRecords,
} from "../scripts/rebuild/lib/candidate-parity-check";
import {
	DETECT_SOURCE,
	type FileAtCommit,
	FOLDER_FIX_LINES,
	fileAtCommit,
	folderFixHolds,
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
import { builtFromTar, FIX_LITERALS } from "../scripts/rebuild/lib/guest-built";
import { hostInputs } from "../scripts/rebuild/lib/host-inputs";
import { probeOfCopy, standInCopy } from "./fixtures/signed-copy";

// Candidate parity (`_docs/16-rebuild.md` → Clean-root builds and maps →
// Candidate root → Candidate parity): the candidate clean root's bundle,
// kept as a tar, is compared offline with the checkout-built host snapshot
// and installed in the guest through the built-app path. These tests break
// each rule on a small fixture.

// builtFromTar reads the whole LaunchServices database to unregister its
// unpacked copy, which takes seconds on a Mac with many registered apps.
setDefaultTimeout(30_000);

const ROOT = join(import.meta.dir, "..");
const temp = mkdtempSync(join(tmpdir(), "yen-237-"));
/** The tree's host inputs, read once: each read hashes every host input. */
const NOW = hostInputs(ROOT);
/** The committed probes, with each candidate probe as a run of the stand-in signed copy. */
/** The causes that explain a difference of one probe; a cause that explains none is a finding. */
const CAUSE_IDS: Record<string, string[]> = {
	"app-home": ["first-prompt-folders", "gatekeeper-signed-copy"],
	"app-repo": ["gatekeeper-signed-copy"],
	"app-repo-sidebar": ["developer-tools-check", "gatekeeper-signed-copy"],
};
const causesOf = (probe: string) =>
	GUEST_CAUSES.filter((c) =>
		(CAUSE_IDS[probe] ?? ["first-prompt-folders"]).includes(c.id),
	);
const COPY_PROBES = readProbeRecords(ROOT).map((g) => probeOfCopy(g, ROOT));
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

/** The fixture's own build as the one admitted build, with an edit. */
function buildsFor(
	tar: string,
	app: string,
	edit?: (b: AdmittedBuild) => void,
): AdmittedBuild[] {
	const build: AdmittedBuild = {
		commit: "abc1234000000000000000000000000000000000",
		executable_sha256: sha256(readFileSync(join(app, "Contents/MacOS/yen"))),
		host_inputs: NOW,
		info_commit: "abc1234",
		manifest_sha256: sha256(canonicalJson(bundleManifest(app))),
		tar_sha256: sha256(readFileSync(tar)),
	};
	edit?.(build);
	return [build];
}

describe("the built-app path takes the candidate bundle from a verified tar", () => {
	test("a tar whose bundle is the receipt's is packed and recorded with both digests", () => {
		const { tar, app } = fakeTar("good");
		const builds = buildsFor(tar, app);
		const scratch = join(temp, "good-scratch");
		const built = builtFromTar(ROOT, tar, scratch, builds, NOW);
		expect(built.record).toMatchObject({
			bundle_id: "com.yenchat.yen",
			commit: "abc1234",
			fix_literals: FIX_LITERALS.length,
			host_inputs: NOW,
			version: "1.313",
			candidate: {
				commit: "abc1234000000000000000000000000000000000",
				manifest_sha256: sha256(canonicalJson(bundleManifest(app))),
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
		const builds = buildsFor(tar, app, (b) => {
			b.manifest_sha256 = "0".repeat(64);
		});
		expect(() =>
			builtFromTar(
				ROOT,
				tar,
				join(temp, "other-manifest-scratch"),
				builds,
				NOW,
			),
		).toThrow(/not the bundle the candidate receipt names/);
	});

	test("refuses a receipt built from other host inputs than the tree's", () => {
		const { tar, app } = fakeTar("other-inputs");
		// Another digest alone, then another file count alone.
		const edits: AdmittedBuild["host_inputs"][] = [
			{ files: NOW.files, sha256: `sha256:${"0".repeat(64)}` },
			{ files: NOW.files + 1, sha256: NOW.sha256 },
		];
		for (const inputs of edits) {
			const builds = buildsFor(tar, app, (b) => {
				b.host_inputs = inputs;
			});
			expect(() =>
				builtFromTar(
					ROOT,
					tar,
					join(temp, "other-inputs-scratch"),
					builds,
					NOW,
				),
			).toThrow(/other host inputs/);
		}
	});

	test("refuses a tar that holds anything beside YEN.app", () => {
		const { tar, app } = fakeTar("extra", FIX_LITERALS, "stray.txt");
		expect(() =>
			builtFromTar(
				ROOT,
				tar,
				join(temp, "extra-scratch"),
				buildsFor(tar, app),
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
				buildsFor(tar, app),
				NOW,
			),
		).toThrow(/not built from the fix/);
	});

	test("refuses a missing tar", () => {
		const { tar, app } = fakeTar("missing");
		expect(() =>
			builtFromTar(
				ROOT,
				join(temp, "absent.tar"),
				join(temp, "missing-scratch"),
				buildsFor(tar, app),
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

	test("an app probe hands a tar to the tar path, which refuses an archive that is not the signed copy", () => {
		const { tar } = fakeTar("dispatch");
		const work = join(temp, "dispatch-work");
		mkdirSync(work, { recursive: true });
		// The refusal comes before the first ssh call, so the host is never reached.
		const result = spawnSync(
			process.execPath,
			[
				join(ROOT, "scripts/rebuild/28-guest-run.ts"),
				"--forbid",
				"fixtureuser,fixturehost",
				"--ssh",
				"fixtureuser@fixturehost.invalid",
				"--run-id",
				"t-candidate-tar",
				"--work",
				work,
				"--built",
				tar,
				"--probe",
				"app-home",
			],
			{
				encoding: "utf8",
				env: { NODE_ENV: "test", PATH: process.env.PATH ?? "/usr/bin:/bin" },
			},
		);
		expect(result.status).not.toBe(0);
		// Without a receipt the same path refuses every archive.
		expect(result.stderr).toMatch(
			/the tar is not the signed copy|signed\.json is missing/,
		);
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
		// The release's 484 paths and the 1,226 engine themes outside the curated set.
		expect(j.paths).toBe(484 + 1226);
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
	const all = COPY_PROBES;
	const builds = [standInCopy(ROOT)];
	const home = causesOf("app-home");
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

	function judge(rs: GuestRecord[], causes = home): string[] {
		return guestJudgment({
			builds,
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
		const adHoc = records((r) => {
			(r.app as { signature: string }).signature = "adhoc";
		});
		expect(judge(adHoc)).toEqual([
			"app-home gatekeeper against the built: cause gatekeeper-signed-copy does not hold: the candidate is not a signed bundle without quarantine that spctl accepts beside an ad hoc host that it rejects",
			"gatekeeper-signed-copy: explains no difference",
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
		// A process whose name only ends in zmx is not the daemon.
		const lookalike = records((r) => {
			r.sessions = { probe: "on", value: "1" };
			(r.app as { tree: string }).tree = "login,xzmx,zsh";
		});
		expect(judge(lookalike)).toContain(
			"rebuild/guest/probes/cp-app-home.json: sessions on, but the app's process tree names no zmx daemon",
		);
	});

	test("a cause that explains no difference fails", () => {
		expect(judge(records(), GUEST_CAUSES).join("\n")).toContain(
			"developer-tools-check: explains no difference",
		);
	});

	test("a missing reference or another guest system fails", () => {
		const noBuilt = records().filter((g) => g.name !== "sg-built-home");
		expect(judge(noBuilt, [])).toEqual([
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
	const all = COPY_PROBES;
	const builds = [standInCopy(ROOT)];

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
			builds,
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

	test("the shell's variable names compare as a set, and a missing name is a difference", () => {
		type Shell = { environment_names: string[] };
		const reversed = committed("cp-shell-off", (r) => {
			const shell = r.shell as Shell;
			shell.environment_names = [...shell.environment_names].reverse();
		});
		expect(judge(reversed)).toEqual([]);
		const fewer = committed("cp-shell-off", (r) => {
			const shell = r.shell as Shell;
			shell.environment_names = shell.environment_names.slice(1);
		});
		expect(judge(fewer)).toEqual([
			"app-shell-off shell:environment_names against the release: a difference with no cause",
		]);
	});
});

// -------------------------------------------- each rule, broken one at a time

const ZERO = "0".repeat(64);

function entryOf(list: SnapEntry[], path: string): SnapEntry {
	const entry = list.find((e) => e.path === path);
	if (!entry) throw new Error(`no entry ${path}`);
	return entry;
}

// On Xcode 27B52 two builds of one commit list the App Intents action data in
// different orders (the pair in `tests/fixtures/candidate-pair`); on 27C47
// five builds give one order. The cause holds only for a build whose receipt
// records 27B52, so on 27C47 an order difference is a finding.
describe("intents-order holds only for a build on Xcode 27B52", () => {
	const INTENTS = "Contents/Resources/Metadata.appintents/extract.actionsdata";
	type Recorded = { toolchain?: { xcode_build: string } };
	const onXcode = (build: string) => (i: BundleInput) => {
		const r = i.receipt as unknown as Recorded;
		if (!r.toolchain) throw new Error("the receipt records no toolchain");
		r.toolchain.xcode_build = build;
	};
	/** The host's action data in another order: other raw bytes, the same sorted digest. */
	const reordered = (i: BundleInput) => {
		entryOf(i.snapshot.host, INTENTS).sha256 = ZERO;
	};
	const both =
		(...edits: ((i: BundleInput) => void)[]) =>
		(i: BundleInput) => {
			for (const edit of edits) edit(i);
		};
	const NO_CAUSE = `rule:app-intents-order ${INTENTS}: a difference with no cause`;

	test("the committed candidate's receipt records 27C47 and its action data has one order", () => {
		const input = bundleInput();
		expect((input.receipt as unknown as Recorded).toolchain?.xcode_build).toBe(
			"27C47",
		);
		expect(entryOf(input.snapshot.host, INTENTS).sha256).toBe(
			entryOf(input.bundle.entries, INTENTS).sha256,
		);
	});

	test("on 27B52 an order difference has the cause", () => {
		const j = bundleJudgment(bundleInput(both(onXcode("27B52"), reordered)));
		expect(j.findings).toEqual([]);
		expect(
			j.assigned.filter((d) => d.path === INTENTS).map((d) => d.cause),
		).toEqual(["intents-order"]);
	});

	test("on 27C47 an order difference is a finding", () => {
		expect(bundleJudgment(bundleInput(reordered)).findings).toEqual([NO_CAUSE]);
	});

	test("a receipt that records no toolchain gives the cause no scope", () => {
		const j = bundleJudgment(
			bundleInput(
				both(reordered, (i) => {
					Reflect.deleteProperty(i.receipt, "toolchain");
				}),
			),
		);
		expect(j.findings).toEqual([NO_CAUSE]);
	});

	test("on 27B52 a cause that explains no difference still fails", () => {
		expect(bundleJudgment(bundleInput(onXcode("27B52"))).findings).toEqual([
			"intents-order: explains no difference",
		]);
	});

	test("on 27B52, action data that differs once sorted, or equal raw bytes, refute intents-order", () => {
		const cause = PARITY_CAUSES.find((c) => c.id === "intents-order");
		if (!cause) throw new Error("no cause intents-order");
		const d = {
			path: INTENTS,
			kind: "file" as const,
			key: "rule:app-intents-order",
		};
		const verdict = (edit: (i: BundleInput) => void) =>
			cause.refuted(d, bundleInput(both(onXcode("27B52"), reordered, edit)));
		expect(verdict(() => undefined)).toBeNull();
		expect(
			verdict((i) => {
				entryOf(i.bundle.entries, INTENTS).order_free_sha256 = ZERO;
			}),
		).toBe("the files differ once keys and lists are sorted");
		expect(
			verdict((i) => {
				entryOf(i.snapshot.host, INTENTS).sha256 = entryOf(
					i.bundle.entries,
					INTENTS,
				).sha256;
			}),
		).toBe("the raw bytes are equal");
	});
});

describe("each bundle cause holds only by its own fact", () => {
	const DIFFERENCES = parityDifferences(
		readJson<ParityBundle>(PARITY_BUNDLE).entries,
		readJson<Snapshot>(SNAPSHOT_FILE).host,
	).differences;
	const pathOf = (key: string): string => {
		const d = DIFFERENCES.find((x) => x.key === key);
		if (!d) throw new Error(`no difference ${key}`);
		return d.path;
	};
	const SEALED = pathOf("rule:signature");
	const SIGNED = pathOf("rule:macho-signature");
	const EXECUTABLE = pathOf("rule:macho-structure");
	const CATALOG = pathOf("rule:asset-catalog-time");
	const PLIST = "Contents/Info.plist";

	/** The cause's verdict on its committed difference at `path`, after an edit to the records. */
	function refute(
		id: string,
		path: string,
		edit: (i: BundleInput) => void,
	): string | null {
		const cause = PARITY_CAUSES.find((c) => c.id === id);
		const d = DIFFERENCES.find((x) => x.path === path && cause?.matches(x));
		if (!cause || !d) throw new Error(`${id} explains nothing at ${path}`);
		return cause.refuted(d, bundleInput(edit));
	}

	function keysOf(list: SnapEntry[]): Record<string, string> {
		const keys = entryOf(list, PLIST).plist_keys;
		if (!keys) throw new Error("no property list keys");
		return keys;
	}

	test("every committed difference has one cause, and its fact holds", () => {
		const input = bundleInput();
		expect(DIFFERENCES.length).toBeGreaterThan(0);
		for (const d of DIFFERENCES) {
			const verdicts = PARITY_CAUSES.filter((c) => c.matches(d)).map((c) =>
				c.refuted(d, input),
			);
			expect(verdicts).toEqual([null]);
		}
	});

	test("a signature record that either bundle lacks refutes signature-record", () => {
		expect(
			refute("signature-record", SEALED, (i) => {
				entryOf(i.bundle.entries, SEALED).type = "file";
			}),
		).toBe("a bundle lacks the signature record");
		expect(
			refute("signature-record", SEALED, (i) => {
				entryOf(i.snapshot.host, SEALED).type = "file";
			}),
		).toBe("a bundle lacks the signature record");
	});

	test("another signature kind, an unread one, or other bytes without the signature refute ad-hoc-signature", () => {
		expect(
			refute("ad-hoc-signature", SIGNED, (i) => {
				i.bundle.facts.signatures[SIGNED] = "Developer ID";
			}),
		).toBe("the candidate's signature is Developer ID");
		expect(
			refute("ad-hoc-signature", SIGNED, (i) => {
				i.bundle.facts.signatures = {};
			}),
		).toBe("the candidate's signature is unread");
		expect(
			refute("ad-hoc-signature", SIGNED, (i) => {
				entryOf(i.bundle.entries, SIGNED).unsigned_masked_sha256 = ZERO;
			}),
		).toBe("the digests without signatures differ");
	});

	test("an unread or empty debug map, one that names no root, or another structure refutes debug-map-root", () => {
		const mapOf = (i: BundleInput) => {
			const map = i.bundle.facts.debug_maps[EXECUTABLE];
			if (!map) throw new Error("no debug map");
			return map;
		};
		expect(
			refute("debug-map-root", EXECUTABLE, (i) => {
				i.bundle.facts.debug_maps = {};
			}),
		).toBe("the debug map was not read");
		expect(
			refute("debug-map-root", EXECUTABLE, (i) => {
				mapOf(i).entries = 0;
				mapOf(i).under_root = 0;
			}),
		).toBe("the debug map was not read");
		expect(
			refute("debug-map-root", EXECUTABLE, (i) => {
				mapOf(i).root_mentions = 0;
			}),
		).toBe("the debug map does not name one root folder");
		expect(
			refute("debug-map-root", EXECUTABLE, (i) => {
				entryOf(i.bundle.entries, EXECUTABLE).structure_sha256 = ZERO;
			}),
		).toBe("the structures differ");
	});

	test("a catalog with no Timestamp, another normalized catalog, or equal raw bytes refute catalog-build-time", () => {
		expect(
			refute("catalog-build-time", CATALOG, (i) => {
				i.bundle.facts.catalogs = {};
			}),
		).toBe("the catalog carries no Timestamp");
		expect(
			refute("catalog-build-time", CATALOG, (i) => {
				const facts = i.bundle.facts.catalogs[CATALOG];
				if (facts) facts.timestamps = 0;
			}),
		).toBe("the catalog carries no Timestamp");
		expect(
			refute("catalog-build-time", CATALOG, (i) => {
				entryOf(i.bundle.entries, CATALOG).catalog_sha256 = ZERO;
			}),
		).toBe("the catalogs differ without their Timestamp and export renditions");
		expect(
			refute("catalog-build-time", CATALOG, (i) => {
				entryOf(i.snapshot.host, CATALOG).sha256 = entryOf(
					i.bundle.entries,
					CATALOG,
				).sha256;
			}),
		).toBe("the raw bytes are equal");
	});

	test("a YENCommit that is not the receipt's, a key that is not its digest, or one commit in both refute build-commit", () => {
		const other =
			"the candidate's YENCommit is not the commit the root fetched";
		expect(
			refute("build-commit", PLIST, (i) => {
				i.bundle.facts.info_commit = "abcdef1";
			}),
		).toBe(other);
		// Six characters of the receipt's commit are too few to name it.
		expect(
			refute("build-commit", PLIST, (i) => {
				i.bundle.facts.info_commit = i.receipt.commit.slice(0, 6);
			}),
		).toBe(other);
		expect(
			refute("build-commit", PLIST, (i) => {
				keysOf(i.bundle.entries).YENCommit = `sha256:${ZERO}`;
			}),
		).toBe("the candidate's key is not its YENCommit");
		expect(
			refute("build-commit", PLIST, (i) => {
				keysOf(i.snapshot.host).YENCommit = `sha256:${ZERO}`;
			}),
		).toBe("the snapshot's key is not the commit it was built at");
		expect(
			refute("build-commit", PLIST, (i) => {
				i.snapshot.built_at.host = i.bundle.facts.info_commit;
				keysOf(i.snapshot.host).YENCommit = String(
					keysOf(i.bundle.entries).YENCommit,
				);
			}),
		).toBe("both bundles name one commit");
	});

	test("two causes for one difference fail, and neither counts as used", () => {
		const commit = PARITY_CAUSES.find((c) => c.id === "build-commit");
		if (!commit) throw new Error("no build-commit cause");
		const j = bundleJudgment(bundleInput(), [
			...PARITY_CAUSES,
			{ ...commit, id: "twin" },
		]);
		expect(j.findings).toEqual([
			"plist:Contents/Info.plist#YENCommit Contents/Info.plist: two causes",
			"build-commit: explains no difference",
			"twin: explains no difference",
		]);
	});
});

describe("the candidate side is the receipt's bundle in every field", () => {
	const ENTRIES = readJson<ParityBundle>(PARITY_BUNDLE).entries;
	const first = (type: SnapEntry["type"]): string => {
		const entry = ENTRIES.find((e) => e.type === type);
		if (!entry) throw new Error(`no ${type} entry`);
		return entry.path;
	};
	const FILE = first("file");
	const LINK = first("link");
	const findings = (edit: (i: BundleInput) => void): string[] =>
		bundleJudgment(bundleInput(edit)).findings;

	test("a manifest that is not the digest root.json names fails", () => {
		// A Mach-O entry holds no raw digest in the parity record, so only the manifest's own digest reads this one.
		expect(
			findings((i) => {
				const entry = i.receipt.bundle_manifest.find(
					(m) => m.path === first("macho"),
				);
				if (entry) entry.sha256 = ZERO;
			}),
		).toEqual(["root.json's manifest is not the digest it names"]);
	});

	test("another commit, inputs digest or inputs file count than root.json's fails", () => {
		expect(
			findings((i) => {
				i.bundle.commit = "f".repeat(40);
			}),
		).toEqual(["the parity record names another commit than root.json"]);
		const inputs = "the parity record names other host inputs than root.json";
		expect(
			findings((i) => {
				i.bundle.host_inputs = {
					files: i.bundle.host_inputs.files,
					sha256: `sha256:${ZERO}`,
				};
			}),
		).toEqual([inputs]);
		expect(
			findings((i) => {
				i.bundle.host_inputs = {
					files: i.bundle.host_inputs.files + 1,
					sha256: i.bundle.host_inputs.sha256,
				};
			}),
		).toEqual([inputs]);
	});

	test("a missing path, a path the manifest lacks, or another link target fails", () => {
		expect(
			findings((i) => {
				i.bundle.entries = i.bundle.entries.filter((e) => e.path !== FILE);
			}),
		).toContain(
			`the parity record holds ${ENTRIES.length - 1} paths, root.json ${ENTRIES.length}`,
		);
		expect(
			findings((i) => {
				entryOf(i.bundle.entries, FILE).path = `${FILE}.other`;
			}),
		).toContain(`${FILE}.other: not in root.json's manifest`);
		expect(
			findings((i) => {
				entryOf(i.bundle.entries, LINK).target = "elsewhere";
			}),
		).toContain(`${LINK}: another link target than root.json's`);
	});

	test("a tree with another file count, or a snapshot of other host inputs, fails", () => {
		expect(
			findings((i) => {
				i.current = { files: i.current.files + 1, sha256: i.current.sha256 };
			}),
		).toEqual([
			"root.json's candidate was built from other host inputs than this tree holds",
		]);
		expect(
			findings((i) => {
				i.snapshot.host_inputs = { files: 1, sha256: `sha256:${ZERO}` };
			}),
		).toEqual([
			"the snapshot's host was built from other host inputs than the candidate",
		]);
	});
});

describe("the bundle facts are read as counts", () => {
	test("a debug map's root is the folder above host/, and the file's mentions of it are counted", () => {
		const nm = [
			"0000000000000000 - 00 0001   OSO /w/root-a/host/build/a.o",
			"0000000000000000 - 00 0001   OSO /w/root-a/host/build/sub/b.o",
			"0000000000000000 - 00 0000    SO /w/root-a/host/",
		].join("\n");
		// The root occurs three times, the objects' own folder twice.
		const bytes = Buffer.from(
			"/w/root-a/host/build/a.o\0/w/root-a/host/build/sub/b.o\0/w/root-a/x\0",
		);
		expect(debugMapOf(nm, bytes)).toEqual({
			entries: 2,
			under_root: 2,
			root_mentions: 3,
		});
		// Objects that share a folder, but none above a host/ folder, name no root.
		expect(debugMapOf(" OSO /a/b/one.o\n OSO /a/b/two.o", bytes)).toEqual({
			entries: 2,
			under_root: 0,
			root_mentions: 0,
		});
		expect(debugMapOf("", bytes)).toEqual({
			entries: 0,
			under_root: 0,
			root_mentions: 0,
		});
	});

	test("a catalog's Timestamp and icon-export renditions are counted apart from its entries", () => {
		expect(
			catalogOf([
				{ Timestamp: 1 },
				{
					RenditionName:
						"AppIcon_0A1B2C3D-0A1B-0A1B-0A1B-0A1B2C3D4E5F-123-0A1B2C3D4E5F6A7B.png",
				},
				{ RenditionName: "plain.png" },
			]),
		).toEqual({ entries: 3, timestamps: 1, export_renditions: 1 });
	});
});

describe("the offline judgment reads the committed records whole", () => {
	test("the committed records give no finding and the committed outputs", () => {
		const result = evaluateParity(ROOT, ["fixtureuser", "fixturehost"]);
		expect(result.findings).toEqual([]);
		for (const [path, body] of result.outputs)
			expect(readFileSync(join(ROOT, path), "utf8")).toBe(body);
	});

	test("a judgment with a finding writes neither parity.json nor the rows, so no reader takes it as proven", () => {
		const outputs: [string, string][] = [
			["rebuild/build/candidate/parity.json", "{}\n"],
			["rebuild/rows/candidate-parity.jsonl", ""],
		];
		const failed = { outputs, findings: ["a finding"], summary: "" };
		expect(parityWrites(failed, false)).toEqual([]);
		expect(parityWrites(failed, true)).toEqual(outputs);
		const clean = { outputs, findings: [], summary: "" };
		expect(parityWrites(clean, false)).toEqual(outputs);
	});

	test("a forbidden name in the parity record fails", () => {
		// `actool` is a word of one cause's text, so only the parity record holds it.
		expect(evaluateParity(ROOT, ["actool"]).findings).toEqual([
			"rebuild/build/candidate/parity.json: forbidden name",
		]);
	});
});

describe("each guest cause and probe rule holds by its own fact", () => {
	const all = COPY_PROBES;
	const builds = [standInCopy(ROOT)];
	const home = causesOf("app-home");
	type Rec = Record<string, unknown>;
	const part = (r: Rec, key: string): Rec => r[key] as Rec;
	const markers = (r: Rec, step: string): Rec => {
		const found = (r.steps as { name: string; markers: Rec }[]).find(
			(s) => s.name === step,
		);
		if (!found) throw new Error(`no step ${step}`);
		return found.markers;
	};

	/** One probe's candidate record and its references, judged alone after an edit. */
	function judge(
		probe: string,
		edit?: (s: { cand: Rec; release: Rec; built: Rec }) => void,
		causes = home,
		fileAt?: FileAtCommit,
	): string[] {
		const spec = GUEST_REFERENCES[probe];
		const pick = (test: (g: GuestRecord) => boolean): GuestRecord => {
			const found = all.find(test);
			if (!found) throw new Error(`a record of ${probe} is missing`);
			return clone(found);
		};
		const cand = pick(
			(g) => g.name.startsWith("cp-") && g.record.probe === probe,
		);
		const release = pick((g) => g.name === spec?.release);
		const built = spec?.built ? pick((g) => g.name === spec.built) : null;
		edit?.({
			cand: cand.record,
			release: release.record,
			built: built?.record ?? {},
		});
		const records = built ? [cand, release, built] : [cand, release];
		for (const g of records) g.text = JSON.stringify(g.record);
		return guestJudgment({
			builds,
			records,
			forbid: ["fixtureuser", "fixturehost"],
			causes,
			references: spec ? { [probe]: spec } : {},
			...(fileAt && { fileAt }),
		}).findings;
	}

	const REFUTED_GATEKEEPER =
		"app-home gatekeeper against the built: cause gatekeeper-signed-copy does not hold: the candidate is not a signed bundle without quarantine that spctl accepts beside an ad hoc host that it rejects";
	const REFUTED_TOOLS =
		"cause developer-tools-check does not hold: the release showed no dialog here, or the candidate lacks the check";

	test("each committed probe compares with no finding", () => {
		for (const probe of Object.keys(GUEST_REFERENCES))
			expect(judge(probe, undefined, causesOf(probe))).toEqual([]);
	});

	test("a crash report or a process tree with no zmx daemon is a difference", () => {
		// The record counts .yencrash and .ips reports together.
		expect(
			judge("app-home", ({ cand }) => {
				part(cand, "app").crash_ips = 1;
			}),
		).toEqual([
			"app-home crash_records against the built: a difference with no cause",
		]);
		// A process whose name only ends in zmx is not the daemon.
		expect(
			judge("app-home", ({ cand }) => {
				const app = part(cand, "app");
				app.tree = String(app.tree).replaceAll(",zmx", ",xzmx");
			}),
		).toEqual([
			"app-home zmx_daemon against the built: a difference with no cause",
		]);
	});

	test("the Gatekeeper cause explains only an accepted signed candidate beside a rejected ad hoc host", () => {
		const refused = [
			REFUTED_GATEKEEPER,
			"gatekeeper-signed-copy: explains no difference",
		];
		// A rejected candidate equals the built host and differs from the release, which the cause does not cover.
		expect(
			judge("app-home", ({ cand }) => {
				part(cand, "app").gatekeeper = "rejected";
			}),
		).toEqual([
			"app-home gatekeeper against the release: a difference with no cause",
			"gatekeeper-signed-copy: explains no difference",
		]);
		expect(
			judge("app-home", ({ cand }) => {
				part(cand, "app").gatekeeper = "unknown";
			}),
		).toContain(REFUTED_GATEKEEPER);
		expect(
			judge("app-home", ({ built }) => {
				part(built, "app").gatekeeper = "unknown";
			}),
		).toEqual(refused);
		expect(
			judge("app-home", ({ built }) => {
				part(built, "app").signature = "other";
			}),
		).toEqual(refused);
		expect(
			judge("app-home", ({ cand }) => {
				part(cand, "app").quarantine = 1;
			}),
		).toEqual(refused);
	});

	test("two causes for one guest difference fail", () => {
		const twin = home
			.filter((c) => c.id === "gatekeeper-signed-copy")
			.map((c) => ({ ...c, id: "twin" }));
		expect(judge("app-home", undefined, [...home, ...twin])).toEqual([
			"app-home gatekeeper against the built: two causes",
			"gatekeeper-signed-copy: explains no difference",
			"twin: explains no difference",
		]);
	});

	test("the developer-tools cause explains only the release's dialog beside a candidate with the check", () => {
		const sidebar = (
			edit: (s: { cand: Rec; release: Rec; built: Rec }) => void,
		): string[] =>
			judge("app-repo-sidebar", edit, causesOf("app-repo-sidebar"));
		// A dialog in the candidate is a difference from the built host, which the cause does not cover.
		const shown = sidebar(({ cand }) => {
			cand.installer_seen = true;
		});
		expect(shown).toContain(
			"app-repo-sidebar dialog against the built: a difference with no cause",
		);
		expect(shown).toContain(
			`app-repo-sidebar install_requests_from_app against the release: ${REFUTED_TOOLS}`,
		);
		expect(
			sidebar(({ cand }) => {
				part(cand, "built").fix_literals = 2;
			}),
		).toContain(
			`app-repo-sidebar dialog against the release: ${REFUTED_TOOLS}`,
		);
		expect(
			sidebar(({ release }) => {
				release.installer_seen = false;
			}),
		).toContain(
			`app-repo-sidebar install_requests_from_app against the release: ${REFUTED_TOOLS}`,
		);
		expect(
			sidebar(({ release }) => {
				part(release, "sidebar").probe = "default";
			}),
		).toContain(
			`app-repo-sidebar dialog against the release: ${REFUTED_TOOLS}`,
		);
	});

	test("the first-prompt cause explains only a search that 1.313 still runs and a fixed candidate has ended", () => {
		const shell = (
			edit?: (s: { cand: Rec; release: Rec; built: Rec }) => void,
		): string[] => judge("app-shell-off", edit, causesOf("app-shell-off"));
		const REFUTED =
			"cause first-prompt-folders does not hold: the reference did not end with the home folder's search running, or the candidate lacks the fix or still runs it";
		expect(shell()).toEqual([]);
		// The search or the question in the candidate equals 1.313, so the other fact stands alone.
		expect(
			shell(({ cand }) => {
				part(cand, "app").tree = "login,zsh,zsh,bash,find";
			}),
		).toContain(
			`app-shell-off front_app_at_end against the release: ${REFUTED}`,
		);
		expect(
			shell(({ cand }) => {
				part(cand, "ui").front_ws_after = "com.example.other";
			}),
		).toContain(
			`app-shell-off front_app_at_end against the release: ${REFUTED}`,
		);
		expect(
			shell(({ cand }) => {
				part(part(cand, "cli"), "files")["lib/ide/common.sh"] = ZERO;
			}),
		).toContain(
			`app-shell-off detect_running_at_end against the release: ${REFUTED}`,
		);
		expect(
			shell(({ release }) => {
				part(release, "app").tree = "login,zsh";
			}),
		).toContain(
			`app-shell-off front_app_at_end against the release: ${REFUTED}`,
		);
	});

	test("the first-prompt cause reads the fixed file at the candidate's commit, never a typed digest", () => {
		const shell = (
			edit?: (s: { cand: Rec; release: Rec; built: Rec }) => void,
			fileAt?: FileAtCommit,
		): string[] =>
			judge("app-shell-off", edit, causesOf("app-shell-off"), fileAt);
		const REFUTED =
			"app-shell-off detect_running_at_end against the release: cause first-prompt-folders does not hold: the reference did not end with the home folder's search running, or the candidate lacks the fix or still runs it";
		const commit = builds[0]?.commit as string;
		const atCommit = fileAtCommit(ROOT, commit, DETECT_SOURCE) as Buffer;
		// The current candidate: its bundled file is its commit's, which holds the fix.
		expect(shell()).toEqual([]);
		// A bundled file that differs from the file at the candidate's commit.
		const other = Buffer.concat([atCommit, Buffer.from("# edited\n")]);
		expect(
			shell(({ cand }) => {
				part(part(cand, "cli"), "files")["lib/ide/common.sh"] = sha256(other);
			}),
		).toContain(REFUTED);
		// A commit whose file lacks the fix, bundled exactly as committed.
		const unfixed = Buffer.from(
			atCommit
				.toString("utf8")
				.split("\n")
				.filter((line) => !line.includes("ide_detect_skips_folder"))
				.join("\n"),
		);
		expect(folderFixHolds(unfixed.toString("utf8"))).toBe(false);
		expect(
			shell(
				({ cand }) => {
					part(part(cand, "cli"), "files")["lib/ide/common.sh"] =
						sha256(unfixed);
				},
				(c, path) => (c === commit && path === DETECT_SOURCE ? unfixed : null),
			),
		).toContain(REFUTED);
		// No file at that commit.
		expect(shell(undefined, () => null)).toContain(REFUTED);
		// A reference that ran the same fixed file is no contrast.
		expect(
			shell(({ release }) => {
				part(part(release, "cli"), "files")["lib/ide/common.sh"] =
					sha256(atCommit);
			}),
		).toContain(REFUTED);
	});

	test("the CLI file at the candidate's commit holds the fix and is the bundled file of every candidate probe", () => {
		const commit = builds[0]?.commit as string;
		const text = (fileAtCommit(ROOT, commit, DETECT_SOURCE) as Buffer).toString(
			"utf8",
		);
		for (const line of FOLDER_FIX_LINES) expect(text).toContain(line);
		expect(folderFixHolds(text)).toBe(true);
		expect(text).toContain("ide_detect_skips_folder");
		const digest = sha256(fileAtCommit(ROOT, commit, DETECT_SOURCE) as Buffer);
		const probes = all.filter((g) => g.name.startsWith("cp-"));
		expect(probes.length).toBe(Object.keys(GUEST_REFERENCES).length);
		for (const g of probes)
			expect(
				(g.record.cli as { files: Record<string, string> }).files[
					"lib/ide/common.sh"
				],
			).toBe(digest);
		// Decision ide-removal deleted the detect, so the tree holds the file no more.
		expect(existsSync(join(ROOT, DETECT_SOURCE))).toBe(false);
	});

	test("a record that differs from the candidate in any bound field is not its probe", () => {
		const edits: ((cand: Rec) => void)[] = [
			(cand) => {
				part(cand, "app").source = "release";
			},
			(cand) => {
				part(part(cand, "built"), "candidate").manifest_sha256 = ZERO;
			},
			(cand) => {
				part(part(cand, "built"), "candidate").commit = "f".repeat(40);
			},
			(cand) => {
				part(part(cand, "built"), "host_inputs").sha256 = `sha256:${ZERO}`;
			},
			(cand) => {
				part(cand, "app").sha256 = ZERO;
			},
			(cand) => {
				markers(cand, "install").commit = "abcdef1";
			},
		];
		for (const edit of edits)
			expect(judge("app-home", ({ cand }) => edit(cand))).toEqual([
				"rebuild/guest/probes/cp-app-home.json: not a probe of the candidate (digest)",
			]);
	});

	test("a failed exit, a watch with no marker, or an app that died did not finish", () => {
		const unfinished =
			"rebuild/guest/probes/cp-app-home.json: the probe did not finish";
		expect(
			judge("app-home", ({ cand }) => {
				cand.probe_exit = 1;
			}),
		).toEqual([unfinished]);
		expect(
			judge("app-home", ({ cand }) => {
				markers(cand, "app-watch").marker = undefined;
			}),
		).toEqual([unfinished]);
		expect(
			judge("app-home", ({ cand }) => {
				part(cand, "app").alive_at_end = "no";
			}),
		).toContain(unfinished);
	});

	test("another /usr/bin/git than the reference's is another guest system", () => {
		expect(
			judge("app-home", ({ cand }) => {
				markers(cand, "system-tools").git_sha256 = ZERO;
			}),
		).toEqual([
			"rebuild/guest/probes/cp-app-home.json: not the guest system of rebuild/guest/probes/gs-app-home.json",
			"rebuild/guest/probes/cp-app-home.json: not the guest system of rebuild/guest/probes/sg-built-home.json",
		]);
	});

	test("a candidate record of a probe with no declared reference fails", () => {
		expect(
			judge("app-home", ({ cand }) => {
				cand.probe = "app-other";
			}),
		).toContain("app-other: no reference is declared");
	});
});
