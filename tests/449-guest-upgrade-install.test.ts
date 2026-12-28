// The one promise 2.000 makes to a 1.313 user: the update installs over it and
// the app runs. The guest run installs 1.313 on a populated home, runs it,
// puts the candidate in its place and runs that. These tests give the judge
// one changed fact at a time.

import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
	chmodSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { canonicalJson } from "../scripts/lib/rebuild-data";
import type { Pins } from "../scripts/rebuild/lib/guest-survival-check";
import {
	crashCountScript,
	launchFacts,
	promptWaitScript,
	quitAppScript,
	showConfigScript,
	TRANSITION_METHOD,
	UPGRADE_KIND,
	type UpgradeRecord,
	upgradeFindings,
	upHomeScript,
} from "../scripts/rebuild/lib/guest-upgrade";

const APP = "/Applications/YEN.app/Contents/MacOS/yen";
const PINS = {
	release: { dmg_sha256: "d", version: "1.313", executable_sha256: "rel" },
	candidate: {
		tar_sha256: "t",
		manifest_sha256: "m",
		commit: "c",
		executable_sha256: "cand",
	},
} as Pins;

function record(change?: (r: UpgradeRecord) => void): UpgradeRecord {
	const launch = (prompts_before: number) => ({
		app_before: "no",
		app_count: "1",
		app_executable: APP,
		open_exit: "0",
		prompts_before,
		prompts_after: prompts_before + 1,
		term: "xterm-yen",
		ended_by: "quit",
	});
	const r: UpgradeRecord = {
		kind: UPGRADE_KIND,
		home: "current",
		transition: { ...TRANSITION_METHOD },
		pins: structuredClone(PINS),
		launches: { release: launch(0), candidate: launch(1) },
		installed: { codesign: "verified", exe_sha256: "cand" },
		show_config_exit: "0",
		crash_records: { before: 1, after: 1 },
	};
	change?.(r);
	return r;
}

const findings = (change?: (r: UpgradeRecord) => void) =>
	upgradeFindings(record(change), PINS);

describe("the judge of the upgrade run", () => {
	test("a run in which both apps opened a pane and quit has no finding", () => {
		expect(findings()).toEqual([]);
	});

	test("a record as the run writes it, with its keys in another order, is of the same apps", () => {
		const written = JSON.parse(canonicalJson(record())) as UpgradeRecord;
		const keys = (o: object) => Object.keys(o).join();
		expect(keys(written.pins.candidate)).not.toBe(keys(PINS.candidate));
		expect(upgradeFindings(written, PINS)).toEqual([]);
	});

	test.each([
		[
			"another candidate",
			(r) => {
				r.pins.candidate.tar_sha256 = "old";
			},
			"the record is of another candidate; run again",
		],
		[
			"another release",
			(r) => {
				r.pins.release.executable_sha256 = "old";
			},
			"the record is of another release; run again",
		],
		[
			"the installed app is not the candidate",
			(r) => {
				r.installed.exe_sha256 = "rel";
			},
			"the installed app is not the candidate",
		],
		[
			"a broken signature",
			(r) => {
				r.installed.codesign = "failed";
			},
			"the installed candidate's signature is failed",
		],
		[
			"an app that ran before the launch",
			(r) => {
				r.launches.candidate.app_before = "yes";
			},
			"candidate: a YEN process ran before the launch",
		],
		[
			"another executable",
			(r) => {
				r.launches.candidate.app_executable = "/tmp/yen";
			},
			"candidate: /tmp/yen ran, not the installed app",
		],
		[
			"no pane",
			(r) => {
				r.launches.candidate.prompts_after = 1;
			},
			"candidate: no new pane reached its prompt",
		],
		[
			"a pane with another TERM",
			(r) => {
				r.launches.candidate.term = "dumb";
			},
			"candidate: the pane's TERM is dumb",
		],
		[
			"an app that did not quit",
			(r) => {
				r.launches.candidate.ended_by = "quit-timeout-kill";
			},
			"candidate: ended by quit-timeout-kill",
		],
		[
			"a 1.313 that never ran",
			(r) => {
				r.launches.release.prompts_after = 0;
			},
			"release: no new pane reached its prompt",
		],
		[
			"a config the candidate refuses",
			(r) => {
				r.show_config_exit = "1";
			},
			"the candidate's +show-config exited 1 on the 1.313 config",
		],
		[
			"a crash",
			(r) => {
				r.crash_records.after = 2;
			},
			"1 crash record was added",
		],
	] as [string, (r: UpgradeRecord) => void, string][])(
		"%s is a finding",
		(_, change, text) => {
			expect(findings(change)).toEqual([text]);
		},
	);

	test("no record is a finding", () => {
		expect(upgradeFindings(null, PINS)).toEqual([
			"no upgrade record: run 103-guest-upgrade.ts --run",
		]);
	});

	test("a step that printed no marker is an error and not a pass", () => {
		expect(() =>
			launchFacts(new Map(), new Map([["prompt_lines", "1"]]), new Map(), 0),
		).toThrow("app_before");
	});
});

describe("the guest scripts", () => {
	const scripts = [
		upHomeScript(),
		promptWaitScript("candidate", 2),
		showConfigScript(),
		quitAppScript("candidate"),
		crashCountScript("after"),
	];
	test("parse, end no process by name, ask for no privilege and delete no tree", () => {
		for (const s of scripts) {
			expect(spawnSync("/bin/sh", ["-n"], { input: s }).status).toBe(0);
			expect(s).not.toMatch(/\b(pkill|killall|sudo)\b|rm -[a-zA-Z]*[rR]/);
		}
	});
	test("count the crash records of both folders, and fail on a folder they cannot read", () => {
		const home = mkdtempSync(join(tmpdir(), "guest-crash-"));
		const folders = [
			".local/state/yen/crash",
			"Library/Logs/DiagnosticReports",
		].map((f) => join(home, f));
		const count = () => {
			const r = spawnSync("/bin/sh", ["-s"], {
				input: crashCountScript("after"),
				encoding: "utf8",
				env: { NODE_ENV: "test", HOME: home, PATH: "/usr/bin:/bin" },
			});
			return { ok: r.status === 0, out: r.stdout.trim().split("\n") };
		};
		const counted = (n: number) => ({
			ok: true,
			out: [`crash_records=${n}`, "marker=up-crash-after"],
		});
		try {
			expect(count()).toEqual(counted(0));
			for (const f of folders) mkdirSync(f, { recursive: true });
			expect(count()).toEqual(counted(0));
			for (const name of ["yen a.ips", "yen-b.ips", "Safari-c.ips"])
				for (const f of folders) writeFileSync(join(f, name), "x");
			expect(count()).toEqual(counted(5));
			for (const f of folders) {
				chmodSync(f, 0o000);
				expect(count()).toEqual({ ok: false, out: [""] });
				chmodSync(f, 0o700);
			}
		} finally {
			for (const f of folders) if (existsSync(f)) chmodSync(f, 0o700);
			rmSync(home, { recursive: true, force: true });
		}
	});
	test("refuse an unsafe label or count", () => {
		expect(() => quitAppScript("a b")).toThrow("unsafe label");
		expect(() => promptWaitScript("a", 0)).toThrow("unsafe line count");
	});
});
