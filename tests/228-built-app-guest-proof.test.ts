import { afterAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sha256 } from "../scripts/lib/rebuild-data";
import { checkAppProbed } from "../scripts/rebuild/28-guest-run";
import {
	BUILT_APP,
	BUILT_CONFIGURATION,
	builtBundle,
	checkBuiltInstall,
	FIX_LITERALS,
	type FixProof,
	fixProofFindings,
	installBuiltScript,
	type ProbeRecord,
} from "../scripts/rebuild/lib/guest-built";
import { keyValues } from "../scripts/rebuild/lib/guest-remote";
import {
	APP_PROBES,
	appWatchScript,
	TREE_PL,
} from "../scripts/rebuild/lib/guest-run";
import { hostInputs, stampFile } from "../scripts/rebuild/lib/host-inputs";

// The fix for the developer-tools dialog of the docked tab sidebar
// (BDF-app.sidebar-git-developer-tools-dialog) ran in the guest as a built
// app: `28-guest-run.ts --probe app-* --built <54 work folder>`. These tests
// check the committed records of that run and the harness logic offline.

const ROOT = join(import.meta.dir, "..");
const PROBES = join(ROOT, "rebuild/guest/probes");
const temp = mkdtempSync(join(tmpdir(), "yen-228-"));
afterAll(() => rmSync(temp, { recursive: true, force: true }));

function record(id: string): ProbeRecord {
	return JSON.parse(readFileSync(join(PROBES, `${id}.json`), "utf8"));
}

const releaseSha256 = (
	JSON.parse(readFileSync(join(ROOT, "rebuild/reference.json"), "utf8")) as {
		release: { sha256: string };
	}
).release.sha256;

/** The committed records of the fix proof, by role. */
export const FIX_PROOF_RECORDS = {
	control: "sg-control",
	shim: "sg-git",
	built: ["sg-built-home", "sg-built-repo", "sg-built-repo-sidebar"],
	release: "sg-release-repo-sidebar",
};

function committedProof(): FixProof {
	return {
		control: record(FIX_PROOF_RECORDS.control),
		shim: record(FIX_PROOF_RECORDS.shim),
		built: FIX_PROOF_RECORDS.built.map(record),
		release: record(FIX_PROOF_RECORDS.release),
		releaseSha256,
	};
}

describe("the committed guest records prove the fix", () => {
	test("controls, three built-app probes with no dialog and a live pane, and the release with the dialog", () => {
		expect(fixProofFindings(committedProof())).toEqual([]);
	});

	test("the built probes ran the bundle of one tracked build that holds the fix", () => {
		const built = FIX_PROOF_RECORDS.built.map(record);
		for (const r of built) {
			expect(r.built?.configuration).toBe(BUILT_CONFIGURATION);
			expect(r.built?.fix_literals).toBe(FIX_LITERALS.length);
			expect(r.built?.commit).toMatch(/^[0-9a-f]{7,40}$/);
			expect(r.built?.host_inputs.sha256).toMatch(/^sha256:[0-9a-f]{64}$/);
		}
		expect(new Set(built.map((r) => r.built?.archive_sha256)).size).toBe(1);
	});
});

// A proof that passes, built from the requirement, for the negative controls.
function goodBuilt(id: string, probe: string): ProbeRecord {
	return {
		id,
		probe,
		installer_seen: false,
		install_requests_from_app: 0,
		app: {
			alive_at_end: "yes",
			pane_shell: "yes",
			sha256: "a".repeat(64),
			source: "built",
			crash_yencrash: 0,
			crash_ips: 0,
		},
		built: {
			archive_sha256: "a".repeat(64),
			bundle_id: "com.yenchat.yen",
			commit: "abc1234",
			configuration: BUILT_CONFIGURATION,
			fix_literals: FIX_LITERALS.length,
			host_inputs: { files: 10, sha256: `sha256:${"b".repeat(64)}` },
			version: "1.313",
		},
		cli_calls: 1,
		prompts: 1,
	};
}

function goodProof(): FixProof {
	return {
		control: { id: "c", probe: "control", installer_seen: false },
		shim: { id: "s", probe: "git", installer_seen: true },
		built: [
			goodBuilt("b1", "app-home"),
			goodBuilt("b2", "app-repo"),
			goodBuilt("b3", "app-repo-sidebar"),
		],
		release: {
			id: "r",
			probe: "app-repo-sidebar",
			installer_seen: true,
			install_requests_from_app: 6,
			app: { sha256: "c".repeat(64), source: "release" },
		},
		releaseSha256: "c".repeat(64),
	};
}

describe("the fix proof rules, each with a negative control", () => {
	test("the fixture proof passes", () => {
		expect(fixProofFindings(goodProof())).toEqual([]);
	});

	const cases: [string, (p: FixProof) => void, RegExp][] = [
		[
			"a built app with a dialog",
			(p) => {
				(p.built[2] as ProbeRecord).installer_seen = true;
			},
			/b3: the built app opened the dialog/,
		],
		[
			"a built app whose log names an install request from the app",
			(p) => {
				(p.built[0] as ProbeRecord).install_requests_from_app = 1;
			},
			/b1: the log names install requests/,
		],
		[
			"a control that saw a dialog",
			(p) => {
				p.control.installer_seen = true;
			},
			/c: the control must be/,
		],
		[
			"a git shim control that saw no dialog",
			(p) => {
				p.shim.installer_seen = false;
			},
			/s: the git shim control saw no dialog/,
		],
		[
			"a dead app counted as no dialog",
			(p) => {
				const app = (p.built[1] as ProbeRecord).app;
				if (app) app.alive_at_end = "no";
			},
			/b2: the app did not live/,
		],
		[
			"an app with no pane shell",
			(p) => {
				const app = (p.built[1] as ProbeRecord).app;
				if (app) app.pane_shell = "no";
			},
			/b2: the app had no pane shell/,
		],
		[
			"a pane that never reached its prompt",
			(p) => {
				(p.built[0] as ProbeRecord).cli_calls = 0;
			},
			/b1: the pane never reached its first prompt/,
		],
		[
			"a crash record in the guest",
			(p) => {
				const app = (p.built[0] as ProbeRecord).app;
				if (app) app.crash_ips = 1;
			},
			/b1: the guest holds a crash record/,
		],
		[
			"an archive whose digest differs",
			(p) => {
				const built = (p.built[2] as ProbeRecord).built;
				if (built) built.archive_sha256 = "d".repeat(64);
			},
			/one archive of one build/,
		],
		[
			"a build of other inputs",
			(p) => {
				const built = (p.built[2] as ProbeRecord).built;
				if (built) built.host_inputs.sha256 = `sha256:${"e".repeat(64)}`;
			},
			/one archive of one build/,
		],
		[
			"a release probe that saw no dialog",
			(p) => {
				p.release.installer_seen = false;
			},
			/r: the release showed no dialog/,
		],
		[
			"a release probe of another artifact",
			(p) => {
				p.releaseSha256 = "f".repeat(64);
			},
			/r: not the release's docked-sidebar probe/,
		],
		[
			"a missing built probe",
			(p) => {
				p.built.pop();
			},
			/built probes are app-home,app-repo, not/,
		],
		[
			"a release record passed as a built probe",
			(p) => {
				const r = p.built[0] as ProbeRecord;
				r.app = { ...r.app, source: "release" };
			},
			/b1: not a built-app probe/,
		],
	];
	for (const [name, breakIt, reason] of cases) {
		test(`refuses ${name}`, () => {
			const proof = goodProof();
			breakIt(proof);
			const findings = fixProofFindings(proof);
			expect(findings.join("\n")).toMatch(reason);
		});
	}
});

function fakeWork(name: string, inputs: string, literals: string[]): string {
	const work = join(temp, name);
	const app = join(work, BUILT_APP);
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
	writeFileSync(
		join(work, stampFile(BUILT_CONFIGURATION)),
		JSON.stringify({
			files: hostInputs(ROOT).files,
			scratch: null,
			sha256: inputs,
		}),
	);
	return work;
}

describe("the built bundle is packed only from this tree's build of the fix", () => {
	const now = hostInputs(ROOT);

	test("a work folder of this tree's inputs with the fix is packed once and recorded", () => {
		const work = fakeWork("good", now.sha256, FIX_LITERALS);
		const first = builtBundle(ROOT, work, join(temp, "good-scratch"));
		expect(first.record).toMatchObject({
			bundle_id: "com.yenchat.yen",
			commit: "abc1234",
			fix_literals: FIX_LITERALS.length,
			host_inputs: now,
			version: "1.313",
		});
		expect(first.record.archive_sha256).toBe(sha256(first.archive));
		const listed = spawnSync(
			"tar",
			["-tzf", join(temp, "good-scratch", "built-app.tgz")],
			{
				encoding: "utf8",
			},
		);
		expect(listed.stdout).toContain("YEN.app/Contents/MacOS/yen");
		const again = builtBundle(ROOT, work, join(temp, "good-scratch"));
		expect(again.record.archive_sha256).toBe(first.record.archive_sha256);
	});

	test("refuses a stamp of other inputs", () => {
		const work = fakeWork("other", `sha256:${"0".repeat(64)}`, FIX_LITERALS);
		expect(() => builtBundle(ROOT, work, join(temp, "other-scratch"))).toThrow(
			/other host inputs/,
		);
	});

	test("refuses a folder with no stamp", () => {
		const work = fakeWork("nostamp", now.sha256, FIX_LITERALS);
		rmSync(join(work, stampFile(BUILT_CONFIGURATION)));
		expect(() =>
			builtBundle(ROOT, work, join(temp, "nostamp-scratch")),
		).toThrow(/no host-input stamp/);
	});

	test("refuses an executable without the developer-tools check", () => {
		const work = fakeWork("nofix", now.sha256, FIX_LITERALS.slice(1));
		expect(() => builtBundle(ROOT, work, join(temp, "nofix-scratch"))).toThrow(
			/not built from the fix/,
		);
	});

	test("the guest install must be the packed bundle", () => {
		const record = builtBundle(
			ROOT,
			fakeWork("install", now.sha256, FIX_LITERALS),
			join(temp, "install-scratch"),
		).record;
		const good = new Map([
			["archive_sha256", "verified"],
			["bundle_id", "com.yenchat.yen"],
			["version", "1.313"],
			["commit", "abc1234"],
		]);
		expect(() => checkBuiltInstall(good, record)).not.toThrow();
		const wrongCommit = new Map(good).set("commit", "fff0000");
		expect(() => checkBuiltInstall(wrongCommit, record)).toThrow(
			/installed commit fff0000 is not the built abc1234/,
		);
		const unverified = new Map(good).set("archive_sha256", "");
		expect(() => checkBuiltInstall(unverified, record)).toThrow(/not verified/);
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

describe("the watch of a built app records a failed or dead app", () => {
	function tree(table: string, pid: number): Map<string, string> {
		const file = join(temp, `tree-${pid}-${table.length}.txt`);
		const script = join(temp, "tree.pl");
		writeFileSync(file, table);
		writeFileSync(script, TREE_PL);
		const run = spawnSync("perl", [script, file, String(pid)], {
			env: { NODE_ENV: "test", PATH: "/usr/bin:/bin" },
			encoding: "utf8",
		});
		expect(run.status).toBe(0);
		return keyValues(run.stdout);
	}

	test("the tree parser finds the pane's zsh under the app", () => {
		const table = [
			"  1     0 /sbin/launchd",
			"500     1 /Applications/YEN.app/Contents/MacOS/yen",
			"520   500 /usr/bin/login",
			"530   520 -zsh",
			"600     1 /bin/zsh",
			"",
		].join("\n");
		const kv = tree(table, 500);
		expect(kv.get("app_tree")).toBe("login,zsh");
		expect(kv.get("pane_shell")).toBe("yes");
		// Negative controls: a zsh outside the app, and an app that never started.
		expect(
			tree(table.replace("520   500", "520     1"), 500).get("pane_shell"),
		).toBe("no");
		expect(tree(table, 0).get("app_descendants")).toBe("0");
	});

	test("only the strict watch requires a live app", () => {
		const strict = appWatchScript(90, true);
		const loose = appWatchScript(90, false);
		for (const script of [strict, loose])
			expect(spawnSync("/bin/sh", ["-n"], { input: script }).status).toBe(0);
		expect(strict).toContain('test "$alive" = yes');
		expect(loose).not.toContain('test "$alive" = yes');
		expect(loose).toContain("app_pid_recorded=no");
		for (const key of [
			"crash_yencrash",
			"crash_ips",
			"pane_shell",
			"app_windows",
		])
			expect(loose).toContain(key);
	});

	test("a dead built app is recorded, while a dead release app is refused", () => {
		const spec = APP_PROBES["app-repo-sidebar"];
		if (!spec) throw new Error("app-repo-sidebar probe missing");
		const dead = new Map([
			["installer_before", "no"],
			["poll_samples", "900"],
			["app_pid_recorded", "yes"],
			["app_executable", "/Applications/YEN.app/Contents/MacOS/yen"],
			["app_alive_at_end", "no"],
			["prompt_folders", ""],
			["cli_calls", "0"],
			["installer_seen", "no"],
		]);
		expect(checkAppProbed(dead, spec, false)).toBe("no");
		expect(() => checkAppProbed(dead, spec, true)).toThrow(/whole watch/);
		const neverStarted = new Map(dead)
			.set("app_pid_recorded", "no")
			.set("app_executable", "");
		expect(checkAppProbed(neverStarted, spec, false)).toBe("no");
		// Loose still refuses a watch that cannot answer.
		expect(() =>
			checkAppProbed(new Map(dead).set("installer_seen", ""), spec, false),
		).toThrow(/no installer result/);
	});
});
