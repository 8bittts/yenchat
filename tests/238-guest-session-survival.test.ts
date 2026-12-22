import { afterAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
	cpSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { canonicalJson } from "../scripts/lib/rebuild-data";
import { checkReport, restoredOf } from "../scripts/rebuild/39-guest-survival";
import { readRecords } from "../scripts/rebuild/lib/app-replies-compare";
import {
	readProbes,
	readShellProbes,
} from "../scripts/rebuild/lib/guest-backing";
import {
	counterSeries,
	endAppScript,
	endDaemonScript,
	FACTS_PL,
	replaceScript,
	type Sample,
	sampleOf,
	sampleScript,
	stageCandidateScript,
	stateOf,
	survivalRcFragment,
	trapOf,
	trapScript,
} from "../scripts/rebuild/lib/guest-survival";
import {
	COUNTER_GAP_SECONDS,
	checkFindings,
	countFindings,
	type Fact,
	failedFacts,
	readPins,
	readSurvivalRecords,
	recordFindings,
	SURVIVAL_KIND,
	SURVIVAL_ROWS,
	SURVIVAL_RUNS,
	type SurvivalFile,
	survivalRows,
	type TransitionRecord,
} from "../scripts/rebuild/lib/guest-survival-check";
import { SIGNED_RECEIPT } from "../scripts/rebuild/lib/signed-candidate";
import { copyPins, standIn } from "./fixtures/signed-copy";

// Session survival in the guest (`_docs/16-rebuild.md` → Session survival in
// the guest): the records of `39-guest-survival.ts --run` and the rules
// `--check` judges them by. Each rule is proved by a fixture that breaks the
// one fact it guards.

const ROOT = join(import.meta.dir, "..");
const pins = copyPins(ROOT);
const temp = mkdtempSync(join(tmpdir(), "yen-238-"));
afterAll(() => rmSync(temp, { recursive: true, force: true }));

const DIGEST = "ab".repeat(32);
const SET = {
	digest: DIGEST,
	pid: 700,
	session: "present",
	nonce_type: "scalar",
} as const;
const ZMX = "zmx-0123456789abcdef";

type Kind = "release" | "candidate";
const exe = (k: Kind) =>
	k === "release"
		? pins.release.executable_sha256
		: pins.candidate.executable_sha256;

/** A sample of a live session under an app with pid `app` running `kind`. */
function sample(
	label: string,
	t: number,
	app: number,
	kind: Kind,
	n: number,
): Sample {
	return {
		label,
		t,
		app: {
			pid: app,
			alive: true,
			start: Math.floor(t) - 10,
			name: "yen",
			exe_sha256: exe(kind),
		},
		shell: { pid: 700, alive: true, start: 5, name: "zsh", ppid: 600 },
		daemon: { pid: 600, alive: true, start: 4, name: ZMX },
		client: {
			count: 1,
			pid: app + 50,
			name: ZMX,
			under_app: true,
			under_app_count: 1,
			same_build: true,
		},
		counter: { lines: n, last_n: n, last_t: t - 0.1 },
		other_shells: 0,
	};
}

/** The sample after the app ended: no app, no client, the session still live. */
function gone(s: Sample, t: number, n: number): Sample {
	return {
		...s,
		label: `gone-${s.label}`,
		t,
		app: { ...s.app, alive: false, start: null, name: null, exe_sha256: null },
		client: {
			count: 0,
			pid: null,
			name: null,
			under_app: false,
			under_app_count: 0,
			same_build: false,
		},
		counter: { lines: n, last_n: n, last_t: t - 0.1 },
	};
}

/** Consecutive counter lines, one a second, ending 0.1 s before each sample. */
function series(fromN: number, toN: number, fromT: number): [number, number][] {
	return Array.from({ length: toN - fromN + 1 }, (_, i) => [
		fromN + i,
		Math.round((fromT + i) * 100) / 100,
	]);
}

const trap = (t: number) => ({
	answered: true,
	digest: DIGEST,
	pid: 700,
	t,
	reason: null,
});

function passing(
	id: string,
	from: Kind,
	to: Kind,
	t0: number,
	app: number,
): TransitionRecord {
	const n0 = Math.round(t0);
	const before = sample("b", t0, app, from, n0);
	const after = sample("a", t0 + 60, app + 300, to, n0 + 60);
	return {
		id,
		from,
		to,
		end: { method: "quit", ended_by: "quit", quit_request: "sent" },
		daemon_end: null,
		replaced: from !== to,
		client_wait: { found: true, seconds: 31 },
		before: { sample: before, trap: trap(t0) },
		gone: { sample: gone(before, t0 + 10, n0 + 10) },
		after: { sample: after, trap: trap(t0 + 60) },
		counter: series(n0, n0 + 60, t0 - 0.1),
		expect: "pass",
		result: "pass",
		failed: [],
	};
}

type Rec = Record<string, unknown> & { transitions: TransitionRecord[] };

/** A finished `sv-upgrade` record whose two transitions survive. */
function upgradeRecord(): Rec {
	const up = passing("upgrade", "release", "candidate", 20, 500);
	const back = passing("rollback", "candidate", "release", 80, 800);
	back.before = up.after;
	return {
		kind: SURVIVAL_KIND,
		id: "sv-upgrade",
		probe: "sv-upgrade",
		evidence: "executed",
		launches: [
			{ app: "release", pid: 500, restored_state: false },
			{ app: "candidate", pid: 800, restored_state: false },
			{ app: "release", pid: 1100, restored_state: true },
		],
		finished: true,
		cleanup: { deleted: true },
		apps: {
			release: { ...pins.release },
			candidate: { ...pins.candidate, archive_sha256: "c".repeat(64) },
		},
		set: { ...SET },
		counter_gap_seconds: COUNTER_GAP_SECONDS,
		state: [0, 1, 2, 3].map((i) => ({
			label: `s${i}`,
			prefs_export: null,
			pref_keys: [],
			files: [],
		})),
		transitions: [up, back],
	};
}

/** A finished `sv-killed` record: the daemon ended before the relaunch, so the session is gone. */
function killedRecord(): Rec {
	const t = passing("killed", "release", "candidate", 20, 500);
	t.end = { method: "kill", ended_by: "kill", quit_request: null };
	t.daemon_end = { daemon_gone: true, shell_gone: true };
	const dead = { alive: false, start: null, name: null };
	const a = t.after.sample;
	t.after = {
		sample: {
			...a,
			daemon: { ...a.daemon, ...dead },
			shell: { ...a.shell, ...dead, ppid: null },
			counter: { lines: 20, last_n: 20, last_t: 19.9 },
		},
		trap: {
			answered: false,
			digest: null,
			pid: null,
			t: null,
			reason: "not-the-recorded-shell",
		},
	};
	t.gone.sample = {
		...t.gone.sample,
		counter: { lines: 20, last_n: 20, last_t: 19.9 },
	};
	t.counter = [[20, 19.9]];
	t.expect = "fail";
	t.result = "fail";
	t.failed = ["daemon", "shell", "trap", "counter"];
	return {
		...upgradeRecord(),
		id: "sv-killed",
		probe: "sv-killed",
		launches: [
			{ app: "release", pid: 500, restored_state: false },
			{ app: "candidate", pid: 800, restored_state: false },
		],
		state: [0, 1, 2].map((i) => ({
			label: `s${i}`,
			prefs_export: null,
			pref_keys: [],
			files: [],
		})),
		transitions: [t],
	};
}

const FORBID = ["guestowner", "guesthost"];
const findings = (r: Rec) =>
	recordFindings(
		"rebuild/guest/probes/x.json",
		JSON.stringify(r),
		pins,
		FORBID,
	);

/** Change one transition's facts without touching what the record claims. */
function edit(r: Rec, i: number, change: (t: TransitionRecord) => void): Rec {
	const copy = JSON.parse(JSON.stringify(r)) as Rec;
	change(copy.transitions[i] as TransitionRecord);
	return copy;
}

describe("a finished run whose session survives, and a negative control that fails by its own rule, stand", () => {
	test("the upgrade and rollback record has no finding", () => {
		expect(findings(upgradeRecord())).toEqual([]);
	});
	test("the negative control fails by the daemon, the shell, the trap and the counter", () => {
		const r = killedRecord();
		expect(
			failedFacts(r.transitions[0] as TransitionRecord, SET, pins),
		).toEqual(["daemon", "shell", "trap", "counter"]);
		expect(findings(r)).toEqual([]);
	});
});

describe("a record of another app than the pins is refused", () => {
	test("another release", () => {
		const r = upgradeRecord();
		(
			r.apps as { release: { executable_sha256: string } }
		).release.executable_sha256 = "e".repeat(64);
		expect(findings(r)).toContain(
			"rebuild/guest/probes/x.json: not the pinned release",
		);
	});
	test("another candidate", () => {
		const r = upgradeRecord();
		(
			r.apps as { candidate: { manifest_sha256: string } }
		).candidate.manifest_sha256 = "e".repeat(64);
		expect(findings(r)).toContain(
			"rebuild/guest/probes/x.json: not the pinned candidate",
		);
	});
	test("the app after the transition runs another executable", () => {
		const r = edit(upgradeRecord(), 0, (t) => {
			t.after.sample.app.exe_sha256 = pins.release.executable_sha256;
		});
		expect(findings(r)).toContain(
			"rebuild/guest/probes/x.json: upgrade: fails app-after",
		);
	});
});

describe("a proof that lacks a fact is refused", () => {
	test("no trap answer after the relaunch", () => {
		const r = edit(upgradeRecord(), 0, (t) => {
			(t.after as { trap?: unknown }).trap = undefined;
		});
		expect(findings(r)).toContain(
			"rebuild/guest/probes/x.json: upgrade: the proof lacks after trap answer",
		);
	});
	test("no sample while no app ran", () => {
		const r = edit(upgradeRecord(), 0, (t) => {
			(t as { gone?: unknown }).gone = undefined;
		});
		expect(findings(r)).toContain(
			"rebuild/guest/probes/x.json: upgrade: the proof lacks gone sample",
		);
	});
	test("no counter lines", () => {
		const r = edit(upgradeRecord(), 0, (t) => {
			t.counter = [];
		});
		expect(findings(r)).toContain(
			"rebuild/guest/probes/x.json: upgrade: the proof lacks counter lines",
		);
	});
});

describe("a pass needs the same daemon and shell, by PID and start", () => {
	const claim = (fact: string) =>
		`rebuild/guest/probes/x.json: upgrade: the record says pass (none), the facts say fail (${fact})`;
	test("another daemon PID", () => {
		const f = findings(
			edit(upgradeRecord(), 0, (t) => {
				t.after.sample.daemon.pid = 601;
			}),
		);
		expect(f).toContain(claim("daemon"));
	});
	test("the same daemon PID with another start", () => {
		const f = findings(
			edit(upgradeRecord(), 0, (t) => {
				t.after.sample.daemon.start = 50;
			}),
		);
		expect(f).toContain(claim("daemon"));
		expect(f).toContain("rebuild/guest/probes/x.json: upgrade: fails daemon");
	});
	test("another shell PID", () => {
		const f = findings(
			edit(upgradeRecord(), 0, (t) => {
				t.after.sample.shell.pid = 701;
			}),
		);
		expect(f).toContain(claim("shell"));
	});
	test("the same shell PID with another start", () => {
		const f = findings(
			edit(upgradeRecord(), 0, (t) => {
				t.after.sample.shell.start = 51;
			}),
		);
		expect(f).toContain(claim("shell"));
	});
});

describe("the counter may not restart or pause past the bound", () => {
	test("a restart", () => {
		const f = findings(
			edit(upgradeRecord(), 0, (t) => {
				const at = t.counter[30] as [number, number];
				t.counter = [
					...t.counter.slice(0, 30),
					...series(1, 31, at[1]).map(
						([, s], i) => [i + 1, s] as [number, number],
					),
				];
				t.after.sample.counter.last_n = 31;
			}),
		);
		expect(f).toContain("rebuild/guest/probes/x.json: upgrade: fails counter");
	});
	test(`a pause longer than ${COUNTER_GAP_SECONDS} s`, () => {
		const f = findings(
			edit(upgradeRecord(), 0, (t) => {
				t.counter = t.counter.map(([n, s], i) => [
					n,
					i >= 30 ? s + COUNTER_GAP_SECONDS + 1 : s,
				]);
				t.after.sample.t += COUNTER_GAP_SECONDS + 1;
			}),
		);
		expect(f).toContain("rebuild/guest/probes/x.json: upgrade: fails counter");
	});
	test("a counter that stopped before the after sample", () => {
		const f = findings(
			edit(upgradeRecord(), 0, (t) => {
				t.after.sample.t += COUNTER_GAP_SECONDS + 1;
			}),
		);
		expect(f).toContain("rebuild/guest/probes/x.json: upgrade: fails counter");
	});
});

describe("the trap must answer with the same digest from the same PID", () => {
	test("another PID", () => {
		const f = findings(
			edit(upgradeRecord(), 0, (t) => {
				if (t.after.trap) t.after.trap.pid = 701;
			}),
		);
		expect(f).toContain("rebuild/guest/probes/x.json: upgrade: fails trap");
	});
	test("another digest", () => {
		const f = findings(
			edit(upgradeRecord(), 0, (t) => {
				if (t.after.trap) t.after.trap.digest = "cd".repeat(32);
			}),
		);
		expect(f).toContain("rebuild/guest/probes/x.json: upgrade: fails trap");
	});
	test("a nonce that the shell exported", () => {
		const r = upgradeRecord();
		(r.set as { nonce_type: string }).nonce_type = "scalar-export";
		expect(findings(r)).toContain(
			"rebuild/guest/probes/x.json: the nonce is scalar-export, not an unexported scalar",
		);
	});
});

describe("the relaunched app must hold a client that was absent while no app ran", () => {
	test("a client while no app ran", () => {
		const f = findings(
			edit(upgradeRecord(), 0, (t) => {
				t.gone.sample.client.count = 1;
			}),
		);
		expect(f).toContain("rebuild/guest/probes/x.json: upgrade: fails client");
	});
	test("no client under the relaunched app", () => {
		const f = findings(
			edit(upgradeRecord(), 0, (t) => {
				t.after.sample.client.under_app = false;
			}),
		);
		expect(f).toContain("rebuild/guest/probes/x.json: upgrade: fails client");
	});
});

describe("the negative control must fail, and by its own rule", () => {
	test("a negative control that passed", () => {
		const r = killedRecord();
		const t = r.transitions[0] as TransitionRecord;
		r.transitions[0] = {
			...passing("killed", "release", "candidate", 20, 500),
			expect: "fail",
			end: t.end,
		};
		expect(findings(r)).toContain(
			"rebuild/guest/probes/x.json: killed: the negative control passed",
		);
	});
	test("a negative control whose daemon survived", () => {
		const r = edit(killedRecord(), 0, (t) => {
			t.after.sample.daemon = { ...t.before.sample.daemon };
		});
		(r.transitions[0] as TransitionRecord).failed = [
			"shell",
			"trap",
			"counter",
		];
		expect(findings(r)).toContain(
			"rebuild/guest/probes/x.json: killed: the negative control does not fail by daemon",
		);
	});
});

describe("a run that did not finish, left its clone or holds a private token is refused", () => {
	test("not finished", () => {
		const r = upgradeRecord();
		r.finished = false;
		expect(findings(r)).toContain(
			"rebuild/guest/probes/x.json: the run did not finish or left its clone",
		);
	});
	test("the clone was not deleted", () => {
		const r = upgradeRecord();
		r.cleanup = { deleted: false };
		expect(findings(r)).toContain(
			"rebuild/guest/probes/x.json: the run did not finish or left its clone",
		);
	});
	test("a forbidden name", () => {
		const r = upgradeRecord();
		(r.state as { files: unknown[] }[])[0]?.files.push({
			path: "guesthost/x",
			size: 1,
			sha256: "f".repeat(64),
		});
		expect(findings(r)).toContain(
			"rebuild/guest/probes/x.json: forbidden name",
		);
	});
	test("a transition list that is not the plan's", () => {
		const r = upgradeRecord();
		r.transitions = r.transitions.slice(0, 1);
		expect(findings(r).join("\n")).toContain("are not the plan's");
	});
});

describe("every declared run has one committed record", () => {
	const file = (id: string): SurvivalFile => ({
		path: `p/${id}.json`,
		text: "",
		record: { id },
	});
	test("a missing and a doubled run", () => {
		const ids = Object.keys(SURVIVAL_RUNS);
		const files = [...ids.slice(1).map(file), file(ids[1] as string)];
		expect(countFindings(files)).toEqual([
			`${ids[0]}: 0 committed records, not 1`,
			`${ids[1]}: 2 committed records, not 1`,
		]);
	});
});

describe("the other readers of the probes folder skip a survival record by its kind", () => {
	const root = join(temp, "readers");
	const dir = join(root, "rebuild/guest/probes");
	mkdirSync(dir, { recursive: true });
	writeFileSync(
		join(dir, "pr-control.json"),
		JSON.stringify({ probe: "control", installer_seen: false, probe_exit: 0 }),
	);
	writeFileSync(
		join(dir, "sh-on.json"),
		JSON.stringify({
			id: "sh-on",
			probe: "app-shell-on",
			app: { source: "release" },
			installer_seen: false,
			probe_exit: 0,
		}),
	);
	writeFileSync(
		join(dir, "ar-on.json"),
		JSON.stringify({
			id: "ar-on",
			probe: "app-replies-on",
			installer_seen: false,
			probe_exit: 0,
		}),
	);
	writeFileSync(
		join(dir, "sv-same.json"),
		JSON.stringify({ ...upgradeRecord(), id: "sv-same", probe: "sv-same" }),
	);
	writeFileSync(
		join(dir, "sv-shell.json"),
		JSON.stringify({
			kind: SURVIVAL_KIND,
			id: "sv-shell",
			probe: "app-shell-on",
			app: { source: "release" },
		}),
	);

	test("29's probe list", () => {
		expect(readProbes(root).map((p) => p.path)).toEqual([
			"rebuild/guest/probes/ar-on.json",
			"rebuild/guest/probes/pr-control.json",
			"rebuild/guest/probes/sh-on.json",
		]);
	});
	test("29's shell probes, even for a survival record that names a shell probe", () => {
		expect(readShellProbes(root).map((p) => p.id)).toEqual(["sh-on"]);
	});
	test("96's reference records, which match by the probe name", () => {
		expect(readRecords(root).on?.path).toBe("rebuild/guest/probes/ar-on.json");
	});
	test("39 reads only records of its kind", () => {
		expect(
			readSurvivalRecords(root)
				.map((f) => f.path)
				.sort(),
		).toEqual([
			"rebuild/guest/probes/sv-same.json",
			"rebuild/guest/probes/sv-shell.json",
		]);
	});
});

describe("the guest side prints what the proof needs and never the nonce", () => {
	test("the fragment writes the nonce only through SHA-256", () => {
		const text = survivalRcFragment("/Users/Shared/yen-run/sv");
		const uses = text.split("\n").filter((l) => l.includes("$_yen_sv_nonce"));
		expect(uses.length).toBe(1);
		for (const line of uses)
			expect(line).toContain('"$_yen_sv_nonce" | /usr/bin/shasum -a 256');
		expect(text).toContain("typeset -g _yen_sv_nonce=");
		expect(text).not.toContain("export _yen_sv_nonce");
		expect(text).not.toContain("export _yen_sv_digest");
	});

	test("the facts reader finds the daemon, the shell and only the session's clients", () => {
		const table = join(temp, "ps.txt");
		const at = "Mon Dec  7 10:00:00 2026";
		const later = "Mon Dec  7 10:00:30 2026";
		writeFileSync(
			table,
			[
				`  100     1 ${at} /Applications/YEN.app/Contents/MacOS/yen`,
				`  110   100 ${at} /usr/bin/login -flp dev /bin/bash --noprofile --norc -c exec -l '/Users/dev/.local/state/yen/zmx/bin/${ZMX}' attach S1 /bin/bash`,
				`  120   110 ${at} -/Users/dev/.local/state/yen/zmx/bin/${ZMX} attach S1 /bin/bash`,
				`  600     1 ${at} /Users/dev/.local/state/yen/zmx/bin/${ZMX} attach S1 /bin/bash`,
				`  700   600 ${later} -zsh`,
				`  800   110 ${at} -/Users/dev/.local/state/yen/zmx/bin/${ZMX} attach S2 /bin/bash`,
				"",
			].join("\n"),
		);
		const t0 = Date.UTC(2026, 11, 7, 10, 0, 0) / 1000;
		const r = spawnSync(
			"perl",
			["-e", FACTS_PL, table, "100", "700", "0", "S1", String(t0)],
			{
				env: { NODE_ENV: "test", PATH: "/usr/bin:/bin", TZ: "UTC" },
			},
		);
		const kv = new Map(
			r.stdout
				.toString()
				.split("\n")
				.filter((l) => l.includes("="))
				.map(
					(l) =>
						[l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1)] as [
							string,
							string,
						],
				),
		);
		kv.set("sample_t", "40");
		kv.set("counter_lines", "3");
		kv.set("counter_last", "3|39.90");
		kv.set("other_shells", "0");
		kv.set("app_exe_sha256", "none");
		const s = sampleOf(kv, "x", 700);
		expect(s.daemon).toEqual({ pid: 600, alive: true, start: 0, name: ZMX });
		expect(s.shell).toEqual({
			pid: 700,
			alive: true,
			start: 30,
			name: "zsh",
			ppid: 600,
		});
		expect(s.client).toEqual({
			count: 1,
			pid: 120,
			name: ZMX,
			under_app: true,
			under_app_count: 1,
			same_build: true,
		});
		expect(s.app.alive).toBe(true);
	});

	test("the parsers refuse what the proof cannot use", () => {
		expect(() => sampleOf(new Map(), "x", 1)).toThrow("no sample_t marker");
		expect(() => trapOf(new Map())).toThrow("no answer marker");
		expect(() =>
			stateOf(
				new Map([
					["pref_count", "1"],
					["file_count", "0"],
					["pref_1", "short|k"],
				]),
				"s",
			),
		).toThrow("pref 1 malformed");
		expect(counterSeries("1 100.5\nnoise\n2 101.5\n", 100)).toEqual([
			[1, 0.5],
			[2, 1.5],
		]);
	});
});

describe("the committed records", () => {
	const files = readSurvivalRecords(ROOT);
	test("every declared run has one record and each stands under the rules", () => {
		expect(countFindings(files)).toEqual([]);
		for (const f of files)
			expect(recordFindings(f.path, f.text, readPins(ROOT), [])).toEqual([]);
	});
	test("the committed rows are the rows of the committed records", () => {
		expect(readFileSync(join(ROOT, SURVIVAL_ROWS), "utf8")).toBe(
			survivalRows(files),
		);
	});
});

const X = "rebuild/guest/probes/x.json";
const asFile = (r: Rec): SurvivalFile => ({
	path: X,
	text: JSON.stringify(r),
	record: r,
});

describe("a record that lacks a fact gets a named finding, never a crash", () => {
	const cases: [string, (r: Rec) => void, string][] = [
		[
			"no sample while no app ran",
			(r) => {
				(r.transitions[0] as { gone?: unknown }).gone = undefined;
			},
			"upgrade: the proof lacks gone sample",
		],
		[
			"no daemon in the after sample",
			(r) => {
				(r.transitions[0] as TransitionRecord).after.sample.daemon =
					undefined as never;
			},
			"upgrade: the proof lacks after daemon",
		],
		[
			"no judgment",
			(r) => {
				(r.transitions[0] as { failed?: unknown }).failed = undefined;
			},
			"upgrade: the proof lacks judgment",
		],
		[
			"no set line",
			(r) => {
				r.set = undefined;
			},
			"no nonce digest or no session in the set line",
		],
		[
			"transitions that are not a list",
			(r) => {
				(r as { transitions: unknown }).transitions = "none";
			},
			"are not the plan's",
		],
	];
	for (const [name, change, finding] of cases)
		test(name, () => {
			const r = JSON.parse(JSON.stringify(upgradeRecord())) as Rec;
			change(r);
			expect(findings(r).join("\n")).toContain(finding);
			expect(() => survivalRows([asFile(r)])).not.toThrow();
		});
	test("the rows keep the transitions whose proof is whole", () => {
		const r = upgradeRecord();
		(r.transitions[0] as { gone?: unknown }).gone = undefined;
		const rows = survivalRows([asFile(r)])
			.split("\n")
			.filter(Boolean)
			.map((l) => JSON.parse(l) as { transition: string });
		expect([...new Set(rows.map((x) => x.transition))]).toEqual(["rollback"]);
	});
});

describe("the app must end by the planned method, and the daemon only where the plan ends it", () => {
	test("a quit that timed out and was killed", () => {
		const r = edit(upgradeRecord(), 0, (t) => {
			t.end.ended_by = "quit-timeout-kill";
		});
		expect(findings(r)).toContain(
			`${X}: upgrade: the app ended by quit-timeout-kill, not by the planned quit`,
		);
	});
	test("a quit that the app was never asked for", () => {
		const r = edit(upgradeRecord(), 0, (t) => {
			t.end.quit_request = "nil";
		});
		expect(findings(r)).toContain(
			`${X}: upgrade: the quit request was nil, not sent`,
		);
	});
	test("a negative control whose daemon the harness did not end", () => {
		const r = edit(killedRecord(), 0, (t) => {
			t.daemon_end = null;
		});
		expect(findings(r)).toContain(
			`${X}: killed: the harness did not end the daemon as planned`,
		);
	});
	test("a daemon ended in a transition that does not plan it", () => {
		const r = edit(upgradeRecord(), 0, (t) => {
			t.daemon_end = { daemon_gone: true, shell_gone: true };
		});
		expect(findings(r)).toContain(
			`${X}: upgrade: the daemon was ended in a transition that does not plan it`,
		);
	});
});

describe("the answers and samples of a transition are in order", () => {
	test("an after answer that is the before answer", () => {
		const r = edit(upgradeRecord(), 0, (t) => {
			if (t.before.trap) t.after.trap = t.before.trap;
		});
		expect(findings(r)).toContain(`${X}: upgrade: fails trap`);
	});
	test("a sample while no app ran that is later than the after sample", () => {
		const r = edit(upgradeRecord(), 0, (t) => {
			t.gone.sample.t = t.after.sample.t + 1;
		});
		expect(findings(r)).toContain(
			`${X}: upgrade: the samples are out of order`,
		);
	});
});

describe("a record states executed evidence and each launch's restore decision", () => {
	test("evidence that is not an executed run", () => {
		const r = upgradeRecord();
		r.evidence = "source-inspected";
		expect(findings(r)).toContain(`${X}: the record is not an executed run`);
	});
	test("a launch with no restore decision", () => {
		const r = upgradeRecord();
		(r.launches as { restored_state: unknown }[])[1] = {
			app: "candidate",
			pid: 800,
			restored_state: null,
		} as never;
		expect(findings(r)).toContain(`${X}: launch 2 has no restore decision`);
	});
	test("launches that are not the run's apps and PIDs", () => {
		const r = upgradeRecord();
		(r.launches as { pid: number }[])[1] = {
			app: "candidate",
			pid: 801,
			restored_state: false,
		} as never;
		expect(findings(r).join("\n")).toContain("the launches are not the run's");
		const short = upgradeRecord();
		(short.launches as unknown[]).pop();
		expect(findings(short).join("\n")).toContain(
			"the launches are not the run's",
		);
	});
});

describe("the offline check needs no private name, and a run does", () => {
	const run = (...args: string[]) =>
		spawnSync(
			process.execPath,
			["scripts/rebuild/39-guest-survival.ts", ...args],
			{ cwd: ROOT, encoding: "utf8" },
		);
	test("--check with no --forbid judges the committed records and rows", () => {
		const r = run("--check");
		expect(r.stdout).toContain(
			"RAN|guest-survival|records=4 transitions=7 rows=56 stale=0 findings=0",
		);
		expect(r.status).toBe(0);
	});
	test("--run with no --forbid stops before it reaches a host", () => {
		const r = run("--run", "sv-same");
		expect(r.status).not.toBe(0);
		expect(r.stderr).toContain("--run needs --forbid");
	});
});

describe("each launch's restore decision comes from AppKit's own log line", () => {
	test("the line of each pid, and no other process", () => {
		const log = [
			"t localhost yen[11]: (AppKit) [com.apple.AppKit:StateRestoration] -[NSApplication _reopenWindowsAsNecessaryIncludingRestorableState:withFullFidelity:completionHandler:] shouldRestoreState=1 hasPersistentStateToRestore=0 shouldS",
			"t localhost yen[22]: (AppKit) [com.apple.AppKit:StateRestoration] -[NSApplication _reopen...] shouldRestoreState=1 hasPersistentStateToRestore=1 shouldS",
			"t localhost other[33]: hasPersistentStateToRestore=1",
		].join("\n");
		expect([...restoredOf(log)]).toEqual([
			[11, false],
			[22, true],
		]);
	});
});

const OTHER = "f".repeat(64);

describe("each condition of a fact fails that fact, and only that fact", () => {
	const cases: [string, Fact, (t: TransitionRecord) => void][] = [
		[
			"the app before is not alive",
			"app-before",
			(t) => {
				t.before.sample.app.alive = false;
			},
		],
		[
			"the app before runs another executable",
			"app-before",
			(t) => {
				t.before.sample.app.exe_sha256 = OTHER;
			},
		],
		[
			"the ended app is still alive",
			"app-gone",
			(t) => {
				t.gone.sample.app.alive = true;
			},
		],
		[
			"the ended app has another PID",
			"app-gone",
			(t) => {
				t.gone.sample.app.pid = 9;
			},
		],
		[
			"the relaunched app is not alive",
			"app-after",
			(t) => {
				t.after.sample.app.alive = false;
			},
		],
		[
			"the relaunched app keeps the old PID",
			"app-after",
			(t) => {
				t.after.sample.app.pid = t.before.sample.app.pid;
			},
		],
		[
			"the daemon is not alive before",
			"daemon",
			(t) => {
				t.before.sample.daemon.alive = false;
			},
		],
		[
			"the daemon is not alive while no app ran",
			"daemon",
			(t) => {
				t.gone.sample.daemon.alive = false;
			},
		],
		[
			"the daemon is not alive after",
			"daemon",
			(t) => {
				t.after.sample.daemon.alive = false;
			},
		],
		[
			"another daemon PID while no app ran",
			"daemon",
			(t) => {
				t.gone.sample.daemon.pid = 601;
			},
		],
		[
			"another daemon start while no app ran",
			"daemon",
			(t) => {
				t.gone.sample.daemon.start = 9;
			},
		],
		[
			"no daemon start in any sample",
			"daemon",
			(t) => {
				for (const o of [t.before, t.gone, t.after])
					o.sample.daemon.start = null;
			},
		],
		[
			"the shell is not alive before",
			"shell",
			(t) => {
				t.before.sample.shell.alive = false;
			},
		],
		[
			"the shell is not alive after",
			"shell",
			(t) => {
				t.after.sample.shell.alive = false;
			},
		],
		[
			"another shell PID before",
			"shell",
			(t) => {
				t.before.sample.shell.pid = 701;
			},
		],
		[
			"the shell before is not the daemon's child",
			"shell",
			(t) => {
				t.before.sample.shell.ppid = 1;
			},
		],
		[
			"the shell after is not the daemon's child",
			"shell",
			(t) => {
				t.after.sample.shell.ppid = 1;
			},
		],
		[
			"the shell after is not zsh",
			"shell",
			(t) => {
				t.after.sample.shell.name = "bash";
			},
		],
		[
			"a before answer with another digest",
			"trap",
			(t) => {
				if (t.before.trap) t.before.trap.digest = OTHER;
			},
		],
		[
			"an after answer the trap did not give",
			"trap",
			(t) => {
				if (t.after.trap) t.after.trap.answered = false;
			},
		],
		[
			"a before answer given after the app ended",
			"trap",
			(t) => {
				if (t.before.trap) t.before.trap.t = t.gone.sample.t + 1;
			},
		],
		[
			"a window that starts at another count than the before sample",
			"counter",
			(t) => {
				t.before.sample.counter.last_n = 19;
			},
		],
		[
			"a window that starts after the before sample",
			"counter",
			(t) => {
				t.before.sample.t -= 0.5;
			},
		],
		[
			"a window that ends at another count than the after sample",
			"counter",
			(t) => {
				t.after.sample.counter.last_n = 99;
			},
		],
		[
			"a window that ends after the after sample",
			"counter",
			(t) => {
				t.after.sample.t -= 2;
			},
		],
		[
			"one line and no later one",
			"counter",
			(t) => {
				const first = t.counter[0] as [number, number];
				t.counter = [first];
				t.after.sample.counter.last_n = first[0];
				t.after.sample.t = first[1] + 2;
			},
		],
		[
			"no client after the relaunch",
			"client",
			(t) => {
				t.after.sample.client.count = 0;
			},
		],
		[
			"a client with no PID",
			"client",
			(t) => {
				t.after.sample.client.pid = null;
			},
		],
		[
			"the daemon counted as the client",
			"client",
			(t) => {
				t.after.sample.client.pid = t.after.sample.daemon.pid;
			},
		],
	];
	for (const [name, fact, change] of cases)
		test(name, () => {
			const r = edit(upgradeRecord(), 0, change);
			expect(
				failedFacts(r.transitions[0] as TransitionRecord, SET, pins),
			).toEqual([fact]);
		});

	test("a negative control whose counter kept going", () => {
		const live = passing("killed", "release", "candidate", 20, 500);
		const r = edit(killedRecord(), 0, (t) => {
			t.counter = live.counter;
			t.after.sample.counter = live.after.sample.counter;
			t.failed = ["daemon", "shell", "trap"];
		});
		expect(findings(r)).toContain(
			`${X}: killed: the negative control does not fail by counter`,
		);
	});
});

describe("each pinned field, each record field and each claim is judged on its own", () => {
	type Apps = {
		release: Record<string, string>;
		candidate: Record<string, string>;
	};
	const apps = (r: Rec) => r.apps as Apps;
	const first = (r: Rec) => r.transitions[0] as TransitionRecord;
	const cases: [string, (r: Rec) => void, string][] = [
		[
			"the release image",
			(r) => {
				apps(r).release.dmg_sha256 = OTHER;
			},
			"not the pinned release",
		],
		[
			"the release version",
			(r) => {
				apps(r).release.version = "1.312";
			},
			"not the pinned release",
		],
		[
			"the release executable",
			(r) => {
				apps(r).release.executable_sha256 = OTHER;
			},
			"not the pinned release",
		],
		[
			"the candidate tar",
			(r) => {
				apps(r).candidate.tar_sha256 = OTHER;
			},
			"not the pinned candidate",
		],
		[
			"the candidate manifest",
			(r) => {
				apps(r).candidate.manifest_sha256 = OTHER;
			},
			"not the pinned candidate",
		],
		[
			"the candidate commit",
			(r) => {
				apps(r).candidate.commit = "f".repeat(40);
			},
			"not the pinned candidate",
		],
		[
			"the candidate executable",
			(r) => {
				apps(r).candidate.executable_sha256 = OTHER;
			},
			"not the pinned candidate",
		],
		[
			"a run that is not declared",
			(r) => {
				r.id = "sv-other";
			},
			"sv-other is not a declared survival run",
		],
		[
			"a set line whose digest is not a SHA-256",
			(r) => {
				(r.set as { digest: string }).digest = "xyz";
			},
			"no nonce digest or no session in the set line",
		],
		[
			"a set line with no session",
			(r) => {
				(r.set as { session: string }).session = "none";
			},
			"no nonce digest or no session in the set line",
		],
		[
			"one state snapshot fewer than the launches need",
			(r) => {
				(r.state as unknown[]).pop();
			},
			"a state snapshot is missing",
		],
		[
			"another counter bound",
			(r) => {
				r.counter_gap_seconds = 60;
			},
			`upgrade: another counter bound than ${COUNTER_GAP_SECONDS} s`,
		],
		[
			"a claimed result that the facts do not give",
			(r) => {
				first(r).result = "fail";
			},
			"upgrade: the record says fail (none), the facts say pass (none)",
		],
		[
			"a claimed failed fact that the facts do not give",
			(r) => {
				first(r).failed = ["daemon"];
			},
			"upgrade: the record says pass (daemon), the facts say pass (none)",
		],
		[
			"a sample holder with no sample",
			(r) => {
				(first(r) as { gone: unknown }).gone = {};
			},
			"upgrade: the proof lacks gone sample",
		],
		[
			"a sample whose daemon is null",
			(r) => {
				(first(r).after.sample as { daemon: unknown }).daemon = null;
			},
			"upgrade: the proof lacks after daemon",
		],
		[
			"no end",
			(r) => {
				(first(r) as { end?: unknown }).end = undefined;
			},
			"upgrade: the proof lacks end",
		],
	];
	for (const [name, change, finding] of cases)
		test(name, () => {
			const r = JSON.parse(JSON.stringify(upgradeRecord())) as Rec;
			change(r);
			expect(findings(r)).toContain(`${X}: ${finding}`);
			expect(() => survivalRows([asFile(r)])).not.toThrow();
		});
});

describe("the check of a tree names stale rows", () => {
	const INPUTS = [
		"rebuild/reference.json",
		"rebuild/captures/reference-artifact-files.jsonl",
		"rebuild/build/candidate/root.json",
		"rebuild/build/candidate/pack.json",
		"rebuild/build/candidate/audit.json",
		SIGNED_RECEIPT,
		SURVIVAL_ROWS,
	];
	const tree = (name: string, receipt?: string): string => {
		const root = join(temp, name);
		for (const path of INPUTS) {
			mkdirSync(join(root, path, ".."), { recursive: true });
			if (receipt && path === SIGNED_RECEIPT)
				writeFileSync(join(root, path), receipt);
			else cpSync(join(ROOT, path), join(root, path));
		}
		mkdirSync(join(root, "rebuild/guest/probes"), { recursive: true });
		for (const f of readSurvivalRecords(ROOT))
			cpSync(join(ROOT, f.path), join(root, f.path));
		return root;
	};
	test("a copy of the committed tree has no finding", () => {
		const c = checkFindings(tree("clean"), []);
		expect(c.findings).toEqual([]);
		expect(c.files.length).toBe(Object.keys(SURVIVAL_RUNS).length);
	});
	test("rows that are not the records' rows", () => {
		const root = tree("stale");
		const path = join(root, SURVIVAL_ROWS);
		writeFileSync(
			path,
			readFileSync(path, "utf8").replace(
				'"result":"holds"',
				'"result":"fails"',
			),
		);
		expect(checkFindings(root, []).findings).toEqual([
			`${SURVIVAL_ROWS} is stale`,
		]);
	});
	test("no rows file", () => {
		const root = tree("norows");
		rmSync(join(root, SURVIVAL_ROWS));
		expect(checkFindings(root, []).findings).toEqual([
			`${SURVIVAL_ROWS} is stale`,
		]);
	});
	test("a forbidden name in a committed record", () => {
		const root = tree("private", canonicalJson(standIn(ROOT)));
		const path = join(root, "rebuild/guest/probes/sv-same.json");
		writeFileSync(
			path,
			readFileSync(path, "utf8").replace(
				'"id": "sv-same"',
				'"id": "sv-same", "note": "guesthost"',
			),
		);
		expect(checkFindings(root, FORBID).findings.join("\n")).toContain(
			"rebuild/guest/probes/sv-same.json: forbidden name",
		);
	});
});

describe("the check's report of a tree", () => {
	const INPUTS = [
		"rebuild/reference.json",
		"rebuild/captures/reference-artifact-files.jsonl",
		"rebuild/build/candidate/root.json",
		"rebuild/build/candidate/pack.json",
		"rebuild/build/candidate/audit.json",
		SIGNED_RECEIPT,
		SURVIVAL_ROWS,
	];
	const tree = (name: string, skip = ""): string => {
		const root = join(temp, name);
		for (const path of INPUTS) {
			mkdirSync(join(root, path, ".."), { recursive: true });
			cpSync(join(ROOT, path), join(root, path));
		}
		mkdirSync(join(root, "rebuild/guest/probes"), { recursive: true });
		for (const f of readSurvivalRecords(ROOT))
			if (!f.path.endsWith(skip || "none"))
				cpSync(join(ROOT, f.path), join(root, f.path));
		return root;
	};
	test("a clean tree exits 0 with the receipt", () => {
		expect(checkReport(tree("report-clean"), [])).toEqual({
			status: 0,
			errors: [],
			receipt:
				"RAN|guest-survival|records=4 transitions=7 rows=56 stale=0 findings=0",
		});
	});
	test("a tree that lacks a declared run exits 1 and names it", () => {
		const report = checkReport(tree("report-missing", "sv-killed.json"), []);
		expect(report.status).toBe(1);
		expect(report.errors).toEqual([
			"FAIL sv-killed: 0 committed records, not 1",
			`FAIL ${SURVIVAL_ROWS} is stale`,
		]);
		expect(report.receipt).toBe(
			"FAIL|guest-survival|records=3 transitions=6 rows=48 findings=2",
		);
	});
});

describe("the facts reader says no where the table says no", () => {
	const at = "Mon Dec  7 10:00:00 2026";
	const table = join(temp, "ps-no.txt");
	writeFileSync(
		table,
		[
			`  100     1 ${at} /Applications/YEN.app/Contents/MacOS/yen`,
			`  600     1 ${at} /Users/dev/.local/state/yen/zmx/bin/${ZMX} attach S1 /bin/bash`,
			`  700   600 ${at} -zsh`,
			`  900     1 ${at} /Users/dev/.local/state/yen/zmx/bin/zmx-fedcba9876543210 attach S3 /bin/bash`,
			"",
		].join("\n"),
	);
	const t0 = Date.UTC(2026, 11, 7, 10, 0, 0) / 1000;
	const facts = (app: string, session: string): Sample => {
		const r = spawnSync(
			"perl",
			["-e", FACTS_PL, table, app, "700", "0", session, String(t0)],
			{ env: { NODE_ENV: "test", PATH: "/usr/bin:/bin", TZ: "UTC" } },
		);
		const kv = new Map(
			r.stdout
				.toString()
				.split("\n")
				.filter((l) => l.includes("="))
				.map((l): [string, string] => [
					l.slice(0, l.indexOf("=")),
					l.slice(l.indexOf("=") + 1),
				]),
		);
		for (const [k, v] of [
			["sample_t", "40"],
			["counter_lines", "3"],
			["counter_last", "3|39.90"],
			["other_shells", "0"],
			["app_exe_sha256", "not-a-digest"],
		] as const)
			kv.set(k, v);
		return sampleOf(kv, "x", 700);
	};
	test("a client outside the app's process tree, from another zmx copy", () => {
		const s = facts("100", "S3");
		expect(s.client).toEqual({
			count: 1,
			pid: 900,
			name: "zmx-fedcba9876543210",
			under_app: false,
			under_app_count: 0,
			same_build: false,
		});
	});
	test("an app PID that is not in the table, and a digest that is not one", () => {
		const s = facts("999", "S1");
		expect(s.app).toEqual({
			pid: null,
			alive: false,
			start: null,
			name: null,
			exe_sha256: null,
		});
		expect(s.client.count).toBe(0);
		expect(s.client.pid).toBeNull();
		expect(s.daemon.alive).toBe(true);
	});
	test("a trap that did not answer, and an answer whose digest is not one", () => {
		expect(
			trapOf(
				new Map([
					["trap_answered", "no"],
					["trap_reason", "no-answer"],
				]),
			),
		).toEqual({
			answered: false,
			digest: null,
			pid: null,
			t: null,
			reason: "no-answer",
		});
		expect(
			trapOf(
				new Map([
					["trap_answered", "yes"],
					["trap_digest", "short"],
					["trap_pid", "7"],
					["trap_t", "1.5"],
				]),
			).digest,
		).toBeNull();
	});
});

describe("a guest script signals or replaces only after it proved its target", () => {
	const before = (script: string, guard: string, act: string) => {
		const lines = script.split("\n");
		const g = lines.findIndex((l) => l.includes(guard));
		const a = lines.findIndex((l) => l.includes(act));
		expect(g).toBeGreaterThanOrEqual(0);
		expect(a).toBeGreaterThan(g);
	};
	test("the app ends only while its PID has the recorded start and runs the app's executable", () => {
		for (const method of ["quit", "kill"] as const) {
			const s = endAppScript(method, 12, "x");
			before(
				s,
				`s/^app_start=//p')" = "12"`,
				method === "kill" ? 'kill -KILL "$app"' : "quit.js",
			);
			before(
				s,
				'test "$(ps -o comm= -p "$app")" =',
				method === "kill" ? 'kill -KILL "$app"' : "quit.js",
			);
		}
	});
	test("the daemon ends only while its PID has the recorded start and a zmx name", () => {
		const s = endDaemonScript(600, 4);
		before(s, `s/^daemon_start=//p')" = "4"`, "kill -KILL 600");
		before(s, "grep -Eq '^daemon_name=zmx(-[0-9a-f]{16})?$'", "kill -KILL 600");
	});
	test("the trap signal goes only to the recorded shell", () => {
		const s = trapScript("x", 5);
		before(
			s,
			'if [ "$now_start" = "5" ] && [ "$now_name" = zsh ]; then',
			'kill -USR1 "$spid"',
		);
	});
	test("the bundle is replaced only while no app runs", () => {
		const s = replaceScript("candidate");
		before(
			s,
			'if pgrep -x yen > /dev/null; then echo "app_running=yes"; exit 1; fi',
			"/bin/rm -R",
		);
	});
	// The reaper run stopped in this step three times with exit 1 and no text:
	// a bare test prints nothing, and the guest shell returned no error stream.
	test("each command that can stop the replace names its reason on the output", () => {
		const lines = replaceScript("candidate")
			.split("\n")
			.filter((l) => /^(test |\/bin\/rm |ditto )/.test(l));
		expect(lines.length).toBe(4);
		for (const line of lines)
			expect(line).toMatch(/ \|\| \{ echo "stopped=[a-z ]+"; exit 1; \}$/);
		for (const line of lines.filter((l) => !l.startsWith("test ")))
			expect(line).toContain(" 2>&1 || ");
	});
	test("a script refuses a value that is not a label, a PID, a method, a digest or a folder", () => {
		expect(() => sampleScript("a b")).toThrow("unsafe label");
		expect(() => sampleScript("x", -1)).toThrow("unsafe daemon pid");
		expect(() => endDaemonScript(0, 4)).toThrow("unsafe daemon pid");
		expect(() => endAppScript("stop" as never, 1, "x")).toThrow(
			"unsafe end method",
		);
		expect(() => stageCandidateScript("short")).toThrow(
			"unsafe archive digest",
		);
		expect(() => survivalRcFragment("/tmp/$(id)")).toThrow("unsafe folder");
	});
});
