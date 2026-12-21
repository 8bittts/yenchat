import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readRows } from "../scripts/rebuild/60-persisted-state";
import { ACCEPTANCE_ROWS } from "../scripts/rebuild/63-upgrade-acceptance";
import {
	guestHomeOf,
	REGENERATION_ADDED_KEYS,
	regeneratedRecord,
	tieFailures,
	transitionOf,
	UPGRADE_RUNS,
	wallpaperOf,
} from "../scripts/rebuild/103-guest-upgrade";
import type { Sample, TrapAnswer } from "../scripts/rebuild/lib/guest-survival";
import {
	browseScript,
	CLI_LIB,
	cliPinsScript,
	collectUpgradeScript,
	controlAppQuitScript,
	controlAppScript,
	controlWaitScript,
	dockReadScript,
	faultScript,
	iconScript,
	keptCliScript,
	launchWithConfigScript,
	liveScript,
	prefKeysScript,
	promptWaitScript,
	quitAppScript,
	sendScript,
	showConfigScript,
	TRANSITION_METHOD,
	upHomeScript,
} from "../scripts/rebuild/lib/guest-upgrade";
import { checklistText } from "../scripts/rebuild/lib/guest-upgrade-checklist";
import {
	childNames,
	domainChanges,
	homeMediaOf,
	homeTree,
	showConfigValues,
	wallpaperEntriesOf,
} from "../scripts/rebuild/lib/guest-upgrade-facts";
import {
	CLI_DIR,
	type Coverage,
	controlResults,
	DISPLAY_OWED,
	type JudgeContext,
	judgeRow,
	MAINTAINED_KEYS,
	NO_LIVE_SESSION,
	type Row,
	type UpgradeRecord,
	type Verdict,
} from "../scripts/rebuild/lib/guest-upgrade-judge";
import {
	outcomeRow,
	upgradeCheckFindings,
	upgradeOutcomes,
} from "../scripts/rebuild/lib/upgrade-outcomes";

const ALT = "xterm-256color";
const CORE_IDE = "/Applications/YEN.app/Contents/Resources/commands/core/ide";
const CLI_BIN = "/Applications/YEN.app/Contents/Resources/bin/yen";
const F = (sha: string) => `F 0644 10 ${sha}`;

function sample(over: {
	daemon?: boolean;
	daemonPid?: number;
	app?: number;
}): Sample {
	const alive = over.daemon ?? true;
	return {
		label: "x",
		t: 1,
		app: {
			pid: over.app ?? 500,
			alive: true,
			start: 1,
			name: "yen",
			exe_sha256: null,
		},
		shell: { pid: 700, alive, start: 2, name: "zsh", ppid: 600 },
		daemon: { pid: over.daemonPid ?? 600, alive, start: 0, name: "zmx" },
		client: {
			count: 1,
			pid: 800,
			name: "zmx",
			under_app: true,
			under_app_count: 1,
			same_build: true,
		},
		counter: { lines: 10, last_n: 10, last_t: 1 },
		other_shells: 0,
	};
}

const trap: TrapAnswer = {
	answered: true,
	digest: "d",
	pid: 700,
	t: 3,
	reason: null,
};

/** A sessions record in which every fact holds; each test breaks one. */
function record(): UpgradeRecord {
	const live = {
		socket: "socket",
		socket_inode: "11",
		rec_zmx: "file",
		rec_owner: "file",
		rec_tty: "file",
		zmx_copy: "zmx-0123456789abcdef",
		zmx_copy_sha256: "c",
		owner_id: "com.yenchat.yen",
		owner_path: "/Applications/YEN.app",
		dir_mode: "700",
	};
	return {
		kind: "upgrade-acceptance",
		run: "up-u1",
		home: "current",
		start: "release",
		faults: [],
		transition: transitionOf(UPGRADE_RUNS["up-u1"] as never),
		labels: {},
		entries: {
			".ssh/config": { s1: F("a"), s2: F("a") },
			"Library/Application Support/com.yenchat.yen/scratchpad.txt": {
				s1: F("b"),
				s2: F("b"),
			},
			".local/state/yen/zmx/bin/zmx-0123456789abcdef": {
				s1: "F 0755 9 z",
				s2: "F 0755 9 z",
			},
		},
		dirs: {
			".ssh": { s1: ["config"], s2: ["config"] },
			"Library/Preferences": {
				s1: ["com.yenchat.yen.plist"],
				s2: ["com.yenchat.yen.plist", "com.apple.x.plist"],
			},
		},
		prefs: {
			"com.yenchat.yen.paneStyle": {
				s0: "string|p",
				s1: "string|p",
				s2: "string|p",
				s3: "string|p",
			},
			SecureInput: {
				s0: "boolean|t",
				s1: "boolean|t",
				s2: "boolean|t",
				s3: "boolean|t",
			},
		},
		domain_changes: {
			"s1-s2": [
				{
					domain: "user~com.yenchat.yen",
					key: "NSWindow Frame",
					change: "added",
				},
			],
		},
		config_keys: {},
		show_config: {
			s1: { exit: "0", values: {} },
			s2: { exit: "0", values: {} },
			s3: { exit: "0", values: {} },
		},
		icon: {},
		live: {
			l1: { ...live },
			l2: {
				...live,
				owner_pid: "900",
				mark1_lines: "1",
				mark2_lines: "1",
				shell_pids: "700,700,",
			},
		},
		kept_cli: {
			root_pid: "700",
			root_bin_dir: CLI_DIR,
			root_project: "empty",
			cli_lib_sha256: "cand",
			watch_1: `ide detect --cached --format env|yes|0.4|${CLI_BIN}`,
		},
		cli_pins: { file: CLI_LIB, release: "rel", candidate: "cand" },
		sessions: {
			kept_pid: 700,
			digest: "d",
			before: sample({}),
			prelaunch: sample({}),
			after: sample({ app: 900 }),
			candidate_gone: sample({}),
			down: sample({ app: 950 }),
			trap_after: trap,
			client_after: true,
			client_down: true,
		},
		prompts: {},
		browse: { ran: true, at_prompt: true },
		dock: null,
		crash: { s2: [], s3: [] },
	};
}

const coverage: Record<string, Coverage> = {
	"UPS-pref.com.yenchat.yen.paneStyle": {
		files: [],
		keys: ["com.yenchat.yen.paneStyle"],
	},
	"UPS-pref.SecureInput": { files: [], keys: ["SecureInput"] },
	"UPS-external.ssh-config": { files: [".ssh/config"], keys: [] },
	"UPS-app-support.scratchpad": {
		files: ["Library/Application Support/com.yenchat.yen/scratchpad.txt"],
		keys: [],
	},
	"UPS-home.install-location": { files: [], keys: [] },
	"UPS-home.agents": { files: [], keys: [] },
};

const row = (
	id: string,
	cites: string[],
	check = "signed-app",
	carry = "must-carry",
): Row => ({ id, check, carry, cites });
const PANE = row("UPG-pref.com.yenchat.yen.paneStyle", [
	"UPS-pref.com.yenchat.yen.paneStyle",
]);
const SSH = row(
	"UPG-external.ssh-config",
	["UPS-external.ssh-config"],
	"signed-app",
	"must-not-touch",
);
const LIVE = row("UPG-live-session", []);
const KEPT = row("UPG-kept-shell-cli", []);
const RECORDS = row("UPG-session.records", []);
const DOWN = row("UPG-downgrade", []);

function ctx(main: UpgradeRecord | null): JudgeContext {
	return { main, floorRelease: null, floorCandidate: null, coverage };
}
const judge = (r: Row, rec: UpgradeRecord | null) => judgeRow(r, ctx(rec), ALT);

describe("guest upgrade transition", () => {
	test("each record names the transition method in a field of its own", () => {
		const t = transitionOf(UPGRADE_RUNS["up-u1"] as never);
		expect(t.method).toEqual({ ...TRANSITION_METHOD });
		expect(t.method.end).toContain("NSRunningApplication.terminate");
		expect(t.method.replace).toContain("ditto");
		expect(t.method.launch).toContain("open -a /Applications/YEN.app");
		expect(t.builds).toEqual(["release", "candidate", "release"]);
		expect(transitionOf(UPGRADE_RUNS["up-u2b"] as never).builds).toEqual([
			"candidate",
			"candidate",
			"candidate",
		]);
	});
});

describe("guest upgrade judge", () => {
	test("a preference row with its stored value kept waits for the display, with a state verdict of its own", () => {
		const v = judge(PANE, record());
		expect(v).toMatchObject({
			outcome: "pending",
			reason: DISPLAY_OWED,
			state: "pass",
		});
		const r = record();
		(r.prefs["com.yenchat.yen.paneStyle"] as Record<string, string | null>).s2 =
			"string|other";
		expect(judge(PANE, r)).toMatchObject({ outcome: "fail", state: "fail" });
	});

	test("an Application Support row waits for the display only when its bytes are kept", () => {
		const r = record();
		const scratch = row("UPG-app-support.scratchpad", [
			"UPS-app-support.scratchpad",
		]);
		expect(judge(scratch, r).reason).toBe(DISPLAY_OWED);
		(
			r.entries[
				"Library/Application Support/com.yenchat.yen/scratchpad.txt"
			] as Record<string, string | null>
		).s2 = null;
		expect(judge(scratch, r)).toMatchObject({
			outcome: "fail",
			reason: expect.stringContaining("removed"),
		});
	});

	test("a must-not-touch file fails on a changed digest or a new name beside it, not on another app's preference file", () => {
		expect(judge(SSH, record()).outcome).toBe("pass");
		const r = record();
		(r.entries[".ssh/config"] as Record<string, string | null>).s2 =
			F("changed");
		expect(judge(SSH, r).reason).toContain("digest changed");
		const n = record();
		(n.dirs[".ssh"] as Record<string, string[] | null>).s2 = [
			"config",
			"known_hosts",
		];
		expect(judge(SSH, n).reason).toContain("known_hosts: new beside it");
		const prefs = row(
			"UPG-prefs.debug-domain",
			["UPS-prefs.debug-domain"],
			"signed-app",
			"must-not-touch",
		);
		const p = record();
		p.entries["Library/Preferences/com.yenchat.yen.debug.plist"] = {
			s1: F("d"),
			s2: F("d"),
		};
		const cov = {
			...coverage,
			"UPS-prefs.debug-domain": {
				files: ["Library/Preferences/com.yenchat.yen.debug.plist"],
				keys: [],
			},
		};
		expect(judgeRow(prefs, { ...ctx(p), coverage: cov }, ALT).outcome).toBe(
			"pass",
		);
	});

	test("rows owed to the transport, a tool base, a person or hardware stay pending with that reason", () => {
		expect(
			judge(
				row(
					"UPG-home.install-location",
					["UPS-home.install-location"],
					"signed-app",
					"must-not-touch",
				),
				record(),
			).reason,
		).toContain("update transport");
		expect(
			judge(row("UPG-home.agents", ["UPS-home.agents"], "automated"), record())
				.reason,
		).toContain("Command Line Tools");
		expect(
			judge(row("UPG-system.grants", [], "human"), record()).reason,
		).toContain("person");
		expect(
			judge(row("UPG-home.remote-terminfo", [], "hardware"), record()).reason,
		).toContain("hardware");
	});

	test("the live session passes only with the same daemon, socket, copy, owner, scrollback and shell", () => {
		expect(judge(LIVE, record()).outcome).toBe("pass");
		const r = record();
		(r.sessions as NonNullable<UpgradeRecord["sessions"]>).after = sample({
			daemon: false,
			app: 900,
		});
		expect(judge(LIVE, r).reason).toContain("daemon gone");
		const o = record();
		(o.live.l2 as Record<string, string>).owner_pid = "500";
		expect(judge(LIVE, o).reason).toContain(".owner record");
	});

	test("the kept shell's call reaches the candidate's CLI at the bundle path, which exports no project and runs no retired command", () => {
		expect(judge(KEPT, record()).outcome).toBe("pass");
		const same = record();
		same.cli_pins = { file: CLI_LIB, release: "cand", candidate: "cand" };
		expect(judge(KEPT, same).reason).toContain("not the candidate's");
		const old = record();
		(old.kept_cli as Record<string, string>).cli_lib_sha256 = "rel";
		expect(judge(KEPT, old).reason).toContain("not the candidate's");
		const exported = record();
		(exported.kept_cli as Record<string, string>).root_project = "project";
		expect(judge(KEPT, exported).reason).toContain("YEN_PROJECT_ROOT");
		const ran = record();
		(ran.kept_cli as Record<string, string>).watch_1 =
			`ide detect --cached --format env|yes|0.4|${CORE_IDE}`;
		expect(judge(KEPT, ran).reason).toContain("commands/core/ide");
		const earlier = record();
		earlier.cli_pins = {
			file: "Contents/Resources/lib/ide/common.sh",
			release: "rel",
			candidate: "cand",
		};
		expect(judge(KEPT, earlier)).toMatchObject({
			outcome: "pending",
			reason: expect.stringContaining("predates the IDE removal"),
		});
		const gone = record();
		(gone.kept_cli as Record<string, string>).root_pid = "none";
		expect(judge(KEPT, gone).reason).toBe("kept shell gone");
	});

	test("session rows wait when no daemon was alive at the candidate launch", () => {
		expect(judge(RECORDS, record()).outcome).toBe("pass");
		const r = record();
		(r.sessions as NonNullable<UpgradeRecord["sessions"]>).prelaunch = sample({
			daemon: false,
		});
		expect(judge(RECORDS, r)).toMatchObject({
			outcome: "pending",
			reason: NO_LIVE_SESSION,
		});
	});

	test("the downgrade judges its own transition: a key the candidate left is kept by 1.313, a key gone before it is not its failure", () => {
		expect(judge(DOWN, record()).outcome).toBe("pass");
		const r = record();
		(r.prefs.SecureInput as Record<string, string | null>).s3 = "boolean|f";
		expect(judge(DOWN, r).reason).toContain("SecureInput");
		const gone = record();
		gone.prefs["com.yenchat.yen.paneStyle"] = {
			s0: "string|p",
			s1: "string|p",
			s2: null,
			s3: null,
		};
		expect(judge(DOWN, gone).outcome).toBe("pass");
		const crash = record();
		crash.crash.s3 = [".local/state/yen/crash/new.yencrash"];
		expect(judge(DOWN, crash).reason).toContain("crash record");
	});
});

describe("guest upgrade controls", () => {
	const fail = (id: string, reason: string): Verdict => ({
		id,
		outcome: "fail",
		reason,
		run: "up-u4b",
		facts: [],
	});
	const exact = [
		fail("UPG-external.ssh-config", ".ssh/config: digest changed"),
		fail(
			"UPG-pref.com.yenchat.yen.paneStyle",
			"com.yenchat.yen.paneStyle: value missing after the transition",
		),
		fail("UPG-live-session", "daemon gone or another pid"),
		fail(
			"UPG-kept-shell-cli",
			"another shell answered; no detect call under the kept shell was seen",
		),
	];

	test("a row judged from another run's record is not a stray of the control, but a row of the control's own run is", () => {
		const floor: Verdict = {
			id: "UPG-floor.wallpaper.schema-1-2",
			outcome: "fail",
			reason: "x",
			run: "up-u2a+up-u2b",
			facts: [],
		};
		expect(
			controlResults([...exact, floor], "up-u4b").every((c) => c.pass),
		).toBe(true);
		const own: Verdict = {
			...floor,
			id: "UPG-home.shell-startup",
			run: "up-u4b",
		};
		expect(
			controlResults([...exact, own], "up-u4b").every((c) => !c.pass),
		).toBe(true);
	});

	test("the kept-shell row of the daemon fault expects the shell the candidate rebuilt to answer, not the old reason", () => {
		const old = exact.map((v) =>
			v.id === "UPG-kept-shell-cli" ? { ...v, reason: "kept shell gone" } : v,
		);
		expect(
			controlResults(old, "up-u4b").find((c) => c.fault === "daemon-kill")
				?.pass,
		).toBe(false);
	});

	test("each control passes when its rows fail for its reason and nothing else fails", () => {
		expect(controlResults(exact, "up-u4b").every((c) => c.pass)).toBe(true);
	});

	test("a stray failing row fails every control, and a missing failure fails its own", () => {
		const stray = controlResults(
			[...exact, fail("UPG-prefs.domain", "x")],
			"up-u4b",
		);
		expect(stray.every((c) => !c.pass)).toBe(true);
		const missing = controlResults(exact.slice(1), "up-u4b");
		expect(missing.find((c) => c.fault === "ssh-byte")?.pass).toBe(false);
		expect(missing.find((c) => c.fault === "pref-delete")?.pass).toBe(true);
	});

	test("the control faults reach only the guest", () => {
		expect(faultScript("ssh-byte")).toContain('>> "$HOME/.ssh/config"');
		expect(faultScript("pref-delete")).toContain(
			"defaults delete com.yenchat.yen com.yenchat.yen.paneStyle",
		);
	});
});

describe("guest upgrade scripts", () => {
	const all = [
		upHomeScript("", true),
		sendScript("mark1", "print -r -- UPG-MARK-1"),
		keptCliScript(),
		liveScript("l1"),
		iconScript("r1"),
		prefKeysScript("s1"),
		showConfigScript("s1"),
		promptWaitScript("launch1", 1),
		launchWithConfigScript(3),
		dockReadScript("read"),
		quitAppScript("launch1"),
		browseScript(),
		collectUpgradeScript(["s0", "s1"]),
	];

	test("no script ends a process by name, escalates, or deletes a tree", () => {
		for (const s of all) {
			expect(s).not.toMatch(/\bpkill\b|\bkillall\b|pgrep -f|\bsudo\b|rm -rf/);
		}
	});

	test("a typed line refuses a quote or a backslash", () => {
		expect(() => sendScript("bad", "echo 'x'")).toThrow("unsafe typed line");
		expect(() => sendScript("bad", "echo \\x")).toThrow("unsafe typed line");
	});

	test("the kept shell's answer keeps private paths out of the markers", () => {
		const s = keptCliScript();
		expect(s).toContain('echo "root_project=other"');
		expect(s).toContain('echo "root_bin_dir=other"');
	});
});

describe("guest upgrade facts", () => {
	test("the tree reader keeps HOME entries with escaped names", () => {
		const t = homeTree(
			"R\tHOME\tpresent\nF\t0644\t3\tabc\tHOME\t.ssh/config\nD\t0755\t0\t-\tHOME\t.ssh\nF\t0644\t1\tx\tTMP\tother\nF\t0644\t2\ty\tHOME\tIcon\\n\n",
		);
		expect(t.get(".ssh/config")).toBe("F 0644 3 abc");
		expect(t.get("Icon\n")).toBe("F 0644 2 y");
		expect(t.has("other")).toBe(false);
		const names = childNames({ s1: t }, [".ssh", "missing"]);
		expect(names[".ssh"]?.s1).toEqual(["config"]);
		expect(names.missing?.s1).toBeNull();
	});

	test("a preference diff without its end line is refused", () => {
		expect(() =>
			domainChanges('{"domain":"user~a","key":"k","change":"added"}\n'),
		).toThrow("no end line");
		expect(
			domainChanges(
				'{"domain":"user~a","key":"k","change":"added"}\n{"end":true,"domains":1}\n',
			),
		).toEqual([{ domain: "user~a", key: "k", change: "added" }]);
	});

	test("effective values write the guest home as $HOME", () => {
		const v = showConfigValues(
			"font-size = 15\nbackground-image = /Users/dev/x.png\nother = 1\n",
			["font-size", "background-image", "term"],
			"/Users/dev",
		);
		expect(v).toEqual({
			"background-image": ["$HOME/x.png"],
			"font-size": ["15"],
			term: [],
		});
	});
});

describe("guest upgrade checklist", () => {
	test("each owed setting has its fixture value and where it shows", () => {
		const text = checklistText(
			[PANE.id, "UPG-app-support.scratchpad"],
			[PANE, row("UPG-app-support.scratchpad", ["UPS-app-support.scratchpad"])],
			coverage,
		);
		expect(text).toContain(
			'| UPG-pref.com.yenchat.yen.paneStyle | `com.yenchat.yen.paneStyle` | "compact" | Settings > Appearance',
		);
		expect(text).toContain(
			"| UPG-app-support.scratchpad | `Library/Application Support/com.yenchat.yen/scratchpad.txt` | the fixture file's content | the Scratchpad panel's text |",
		);
	});
});

describe("guest upgrade media folder times", () => {
	test("the collection records when Movies and Movies/TV were made and when each launch began, from the first launch", () => {
		const s = collectUpgradeScript(["s0", "s1"]);
		expect(s).toContain('stat -f %B "$HOME/$d"');
		expect(s).toContain("open-stderr-");
		expect(s).toContain("home-media.txt");
	});

	test("the times read back as seconds from the first launch, or absent", () => {
		expect(
			homeMediaOf(
				"dir Movies 95\ndir Movies/TV 96\ndir Music absent\nlaunch 1 0\nlaunch 2 71\n",
			),
		).toEqual({
			dirs: { Movies: 95, "Movies/TV": 96, Music: null },
			launches: { "1": 0, "2": 71 },
		});
		expect(() => homeMediaOf("dir Movies soon\n")).toThrow("home media line");
	});
});

describe("guest upgrade kept-shell watcher and the control clone", () => {
	test("the watcher also matches the command the wrapper execs, keeps its full bundle path, and pins the bundled entry script", () => {
		const s = keptCliScript();
		expect(s).toContain("commands/core/");
		expect(s).toContain(CLI_BIN);
		expect(s).toContain("cli_lib_sha256=");
		expect(cliPinsScript()).toContain("Contents/Resources/bin/yen");
	});

	test("U1b repeats U1, and the control clone runs the same timeline with no YEN", () => {
		expect(UPGRADE_RUNS["up-u1b"]).toEqual(UPGRADE_RUNS["up-u1"] as never);
		expect(UPGRADE_RUNS["up-c0"]).toMatchObject({
			control: true,
			home: "current",
		});
		const w = controlWaitScript("s2", 183);
		expect(w).toContain("sleep");
		expect(w).toContain("marker=up-wait-s2");
		expect(w).not.toMatch(/YEN\.app|open -a/);
	});
});

describe("guest upgrade named causes", () => {
	const SHELL = row(
		"UPG-home.shell-startup",
		["UPS-home.shell-startup"],
		"signed-app",
		"must-not-touch",
	);
	const DOCK = row(
		"UPG-prefs.system-dock-trackpad",
		["UPS-prefs.system-dock-trackpad"],
		"signed-app",
		"must-not-touch",
	);
	const cov = {
		...coverage,
		"UPS-home.shell-startup": { files: [".zshrc"], keys: [] },
		"UPS-prefs.system-dock-trackpad": { files: [], keys: [] },
	};
	const home = [".zshrc", "Library"];
	const media = (tv: number | null) => ({
		dirs: {
			Movies: tv === null ? null : 120,
			"Movies/TV": tv,
			Music: null,
			Pictures: null,
		},
		launches: { "1": 0 },
	});

	function main(extra: string[], tv: number | null = 120): UpgradeRecord {
		const r = record();
		r.run = "up-u4b";
		r.entries[".zshrc"] = { s1: F("z"), s2: F("z") };
		r.dirs["."] = { s1: home, s2: [...home, ...extra] };
		r.home_media = media(tv);
		return r;
	}
	function control(
		name: string,
		changes: { domain: string; key: string; change: string }[],
		app?: string,
	): UpgradeRecord {
		const r = record();
		r.run = name;
		r.transition = { method: r.transition.method, builds: [] };
		r.dirs["."] = { s1: home, s2: [...home, "Movies"] };
		r.home_media = media(177);
		r.domain_changes = { "s1-s2": changes };
		if (app) (r as UpgradeRecord & { control_app?: string }).control_app = app;
		return r;
	}
	const gms = {
		domain: "host~NSGlobalDomain",
		key: "com.apple.gms.availability.unifiedReasons",
		change: "changed",
	};
	const dock = {
		domain: "user~com.apple.dock",
		key: "recent-apps",
		change: "changed",
	};
	const c0 = control("up-c0", [gms]);
	const c1 = control(
		"up-c1",
		[
			gms,
			dock,
			{ domain: "user~com.apple.dock", key: "mod-count", change: "changed" },
		],
		"TextEdit",
	);
	const judgeWith = (r: Row, rec: UpgradeRecord, noYen: UpgradeRecord[]) =>
		judgeRow(
			r,
			{
				main: rec,
				floorRelease: null,
				floorCandidate: null,
				coverage: cov,
				noYen,
			},
			ALT,
		);

	test("a new Movies folder with Movies/TV passes under macos-media-library only with a no-YEN control that shows it", () => {
		const v = judgeWith(SHELL, main(["Movies"]), [c0]);
		expect(v).toMatchObject({
			outcome: "pass",
			cause: { id: "macos-media-library", rests_on: ["up-c0"] },
		});
		expect(judgeWith(SHELL, main(["Movies"]), []).outcome).toBe("fail");
		expect(
			judgeWith(SHELL, main(["Movies", "Pictures"]), [c0]).reason,
		).toContain("Pictures");
		expect(judgeWith(SHELL, main(["Movies"], null), [c0]).outcome).toBe("fail");
	});

	test("macOS-maintained keys pass only from the exact list, each shown changing in a no-YEN control; the Dock keys need a control that launched another app", () => {
		const r = main([]);
		r.domain_changes = { "s1-s2": [gms] };
		expect(judgeWith(DOCK, r, [c0])).toMatchObject({
			outcome: "pass",
			cause: { id: "macos-maintained-preferences", rests_on: ["up-c0"] },
		});
		r.domain_changes = { "s1-s2": [gms, dock] };
		expect(judgeWith(DOCK, r, [c0]).reason).toContain("recent-apps");
		expect(judgeWith(DOCK, r, [c0, c1])).toMatchObject({
			outcome: "pass",
			cause: { id: "macos-maintained-preferences" },
		});
		r.domain_changes = {
			"s1-s2": [
				gms,
				{ domain: "user~com.apple.dock", key: "autohide", change: "changed" },
			],
		};
		expect(judgeWith(DOCK, r, [c0, c1]).reason).toContain("autohide");
		expect(MAINTAINED_KEYS).toEqual([
			"host~NSGlobalDomain com.apple.gms.availability.unifiedReasons",
			"host~NSGlobalDomain com.apple.gms.availability.useCaseReadiness",
			"host~NSGlobalDomain com.apple.gms.enhancedSiri.lastUpdated",
			"host~NSGlobalDomain com.apple.gms.enhancedSiri.reasons",
			"user~com.apple.dock mod-count",
			"user~com.apple.dock recent-apps",
		]);
	});

	test("the control clone with another app launches it where the main run launches YEN, and ends it by pid", () => {
		expect(UPGRADE_RUNS["up-c1"]).toMatchObject({
			control: true,
			controlApp: "TextEdit",
		});
		const s = controlAppScript("launch1", "TextEdit");
		expect(s).toContain("open -a TextEdit");
		expect(s).not.toMatch(/YEN\.app|tell application/);
		expect(controlAppQuitScript("launch1")).toContain("quit.js");
	});
});

describe("guest upgrade wallpaper entries", () => {
	const WROW = row("UPG-floor.wallpaper.schema-1-2", [
		"UPF-wallpaper.schema-1-2",
	]);
	const SCHEMA = "com.yenchat.yen.movingWallpaper.persistenceSchemaVersion";
	type Entry = Record<string, string | number | boolean>;
	const one: Entry = {
		displayID: 1,
		spaceID: 1,
		spaceIndex: 0,
		path: "$HOME/a.mp4",
		youtubeURL: "https://www.youtube.com/watch?v=a",
		displayUUID: true,
	};
	const two: Entry = {
		displayID: 2,
		spaceID: 5,
		path: "$HOME/a.mp4",
		youtubeURL: "https://www.youtube.com/watch?v=b",
		displayUUID: false,
	};
	function floor(name: string, entries: Entry[] | null): UpgradeRecord {
		const r = record();
		r.run = name;
		r.prefs = { [SCHEMA]: { f3: "integer|3" } };
		if (entries) r.wallpaper = { f3: entries };
		return r;
	}
	const judgeFloor = (a: UpgradeRecord, b: UpgradeRecord) =>
		judgeRow(
			WROW,
			{ main: null, floorRelease: a, floorCandidate: b, coverage },
			ALT,
		);

	test("the same entries in another order pass; the display UUID counts only by presence", () => {
		expect(
			judgeFloor(floor("up-u2a", [one, two]), floor("up-u2b", [two, one]))
				.outcome,
		).toBe("pass");
	});

	test("a field other than the display UUID that differs fails", () => {
		const v = judgeFloor(
			floor("up-u2a", [one, two]),
			floor("up-u2b", [{ ...one, spaceIndex: 1 }, two]),
		);
		expect(v.outcome).toBe("fail");
		expect(v.reason).toContain("display 1");
	});

	test("a missing or extra entry fails", () => {
		expect(
			judgeFloor(floor("up-u2a", [one, two]), floor("up-u2b", [one])).reason,
		).toContain("display 2");
		expect(
			judgeFloor(floor("up-u2a", [one]), floor("up-u2b", [one, two])).reason,
		).toContain("display 2");
	});

	test("a display UUID on one side and none on the other fails", () => {
		expect(
			judgeFloor(
				floor("up-u2a", [one, two]),
				floor("up-u2b", [one, { ...two, displayUUID: true }]),
			).reason,
		).toContain("displayUUID");
	});

	test("a record without parsed entries cannot pass, and the schema version still counts", () => {
		const unrecorded = judgeFloor(
			floor("up-u2a", null),
			floor("up-u2b", [one]),
		);
		expect(unrecorded.outcome).toBe("pending");
		expect(unrecorded.reason).toContain("not recorded");
		const b = floor("up-u2b", [one, two]);
		(b.prefs[SCHEMA] as Record<string, string | null>).f3 = "integer|2";
		expect(judgeFloor(floor("up-u2a", [one, two]), b).reason).toContain(SCHEMA);
	});

	test("the entries are read from an exported plist with the home as $HOME, data as a digest and the UUID as presence", () => {
		const xml = `<plist><dict><key>com.yenchat.yen.movingWallpaper.desktopFiles</key><array><dict><key>displayID</key><integer>1</integer><key>displayUUID</key><string>73E2A962-9A54-43C8-880F-098E1CFB76E6</string><key>path</key><string>/Users/dev/a.mp4</string><key>bookmark</key><data>AAEC</data><key>muted</key><true/></dict><dict><key>displayID</key><integer>2</integer><key>spaceID</key><integer>5</integer></dict></array><key>other</key><string>x</string></dict></plist>`;
		const e = wallpaperEntriesOf(xml, "/Users/dev");
		expect(e).toEqual([
			{
				bookmark:
					"sha256:ae4b3280e56e2faf83f414a6e3dabe9d5fbe18976544c05fed121accb85b53fc",
				displayID: 1,
				displayUUID: true,
				muted: true,
				path: "$HOME/a.mp4",
			},
			{ displayID: 2, displayUUID: false, spaceID: 5 },
		]);
		expect(
			wallpaperEntriesOf("<plist><dict></dict></plist>", "/Users/dev"),
		).toBeNull();
		expect(() =>
			wallpaperEntriesOf(
				`<plist><dict><key>com.yenchat.yen.movingWallpaper.desktopFiles</key><array><dict><key>x</key><dict></dict></dict></array></dict></plist>`,
				"/Users/dev",
			),
		).toThrow("unparsed");
	});
});

describe("guest upgrade outcomes in the acceptance rows", () => {
	const base: Row = {
		id: "UPG-config.fixture",
		check: "signed-app",
		carry: "must-carry",
		cites: ["UPS-config.fixture"],
		candidate_evidence: null,
		evidence: "source-inspected",
		status: "pending",
	};
	function runRecord(name: string): UpgradeRecord {
		const r = record();
		r.run = name;
		return r;
	}
	const records = Object.fromEntries(
		["up-u1b", "up-u2a", "up-u2b", "up-c0", "up-c1"].map((n) => [
			n,
			runRecord(n),
		]),
	);
	const v = (over: Partial<Verdict>): Verdict => ({
		id: base.id,
		outcome: "pass",
		reason: "",
		run: "up-u1b",
		facts: [],
		...over,
	});

	test("a pass names its run record and the transition method field", () => {
		const got = outcomeRow(base, v({}), records);
		expect(got.status).toBe("pass");
		expect(got.evidence).toBe("executed");
		expect(got.candidate_evidence).toBe("rebuild/guest/upgrade/up-u1b.json");
		expect(String(got.transition)).toContain("transition.method");
		expect(String(got.transition)).toContain(TRANSITION_METHOD.replace);
		expect(String(got.notes)).toContain("Phase 6");
	});

	test("a floor pass cites the candidate record and lists both", () => {
		const got = outcomeRow(base, v({ run: "up-u2a+up-u2b" }), records);
		expect(got.candidate_evidence).toBe("rebuild/guest/upgrade/up-u2b.json");
		expect(got.records).toEqual([
			"rebuild/guest/upgrade/up-u2a.json",
			"rebuild/guest/upgrade/up-u2b.json",
		]);
	});

	test("a pass that rests on a named cause names the cause and its control records", () => {
		const cause = {
			id: "macos-media-library" as const,
			rests_on: ["up-c0"],
			entries: ["./Movies"],
		};
		const got = outcomeRow(base, v({ cause }), records);
		expect(got.cause).toEqual({
			id: "macos-media-library",
			rests_on: ["rebuild/guest/upgrade/up-c0.json"],
			entries: ["./Movies"],
		});
		expect(got.records).toContain("rebuild/guest/upgrade/up-c0.json");
	});

	test("display owed keeps the row pending with the stored-state verdict and the checklist", () => {
		const got = outcomeRow(
			base,
			v({ outcome: "pending", reason: DISPLAY_OWED, state: "pass" }),
			records,
		);
		expect(got.status).toBe("pending");
		expect(got.state).toBe("pass");
		expect(got.candidate_evidence).toBe("rebuild/guest/upgrade/up-u1b.json");
		expect(String(got.notes)).toContain(DISPLAY_OWED);
		expect(String(got.notes)).toContain("rebuild/upgrade/display-checklist.md");
	});

	test("any other pending row keeps its reason and cites no record", () => {
		const got = outcomeRow(
			base,
			v({ outcome: "pending", reason: "person: a step", run: null }),
			records,
		);
		expect(got.status).toBe("pending");
		expect(got.candidate_evidence).toBeNull();
		expect(got.evidence).toBe("source-inspected");
		expect(got.notes).toBe("Pending: person: a step.");
	});

	test("a pass or fail whose record is missing stops instead of closing the row", () => {
		expect(() => outcomeRow(base, v({ run: "up-u9" }), records)).toThrow(
			"up-u9",
		);
		expect(() => outcomeRow(base, v({ run: null }), records)).toThrow("no run");
	});

	test("legacy-userinfo waits on a person, by the operator's decision", () => {
		const id = "UPG-floor.notification.legacy-userinfo";
		const out = judgeRow(
			row(id, ["UPF-notification.legacy-userinfo"]),
			{ main: null, floorRelease: null, floorCandidate: null, coverage },
			ALT,
		);
		expect(out.outcome).toBe("pending");
		expect(out.reason.startsWith("person: ")).toBe(true);
	});

	test("the committed rows carry exactly the judge's outcomes", () => {
		const root = join(import.meta.dir, "..");
		const rows = readRows(root, ACCEPTANCE_ROWS);
		const outcomes = upgradeOutcomes(root, rows as unknown as Row[]);
		expect(rows.map((r) => r.status)).toEqual(outcomes.map((r) => r.status));
		expect(rows.filter((r) => r.status === "pass").length).toBeGreaterThan(0);
		expect(rows.filter((r) => r.status === "fail")).toEqual([]);
	});
});

describe("guest upgrade offline check", () => {
	const pass = (id: string): Verdict => ({
		id,
		outcome: "pass",
		reason: "",
		run: "up-u4b",
		facts: [],
	});
	const fail = (id: string, reason: string): Verdict => ({
		id,
		outcome: "fail",
		reason,
		run: "up-u4b",
		facts: [],
	});
	const controls = [
		fail("UPG-external.ssh-config", "digest changed"),
		fail(
			"UPG-pref.com.yenchat.yen.paneStyle",
			"x: value missing after the transition",
		),
		fail("UPG-live-session", "daemon gone"),
		fail("UPG-kept-shell-cli", "another shell answered"),
	];

	test("passes with no failed row, every control as expected and a current checklist", () => {
		expect(
			upgradeCheckFindings([pass("UPG-a")], controls, "list\n", "list\n"),
		).toEqual([]);
	});

	test("fails closed on a failed row, a missing or failed control, and a stale checklist", () => {
		expect(
			upgradeCheckFindings([fail("UPG-a", "why")], controls, "l", "l"),
		).toEqual(["UPG-a: fail: why"]);
		expect(upgradeCheckFindings([], null, "l", "l")).toEqual([
			"no control run record",
		]);
		expect(upgradeCheckFindings([], controls.slice(1), "l", "l")[0]).toContain(
			"control ssh-byte",
		);
		expect(upgradeCheckFindings([], controls, "new", "old")).toEqual([
			"rebuild/upgrade/display-checklist.md is stale",
		]);
		expect(upgradeCheckFindings([], controls, "new", null)).toEqual([
			"rebuild/upgrade/display-checklist.md is stale",
		]);
	});
});

describe("guest upgrade wallpaper facts from a collection", () => {
	const KEY = "com.yenchat.yen.movingWallpaper.desktopFiles";
	const plist = (path: string) =>
		`<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n<plist version="1.0"><dict><key>${KEY}</key><array><dict><key>displayID</key><integer>1</integer><key>path</key><string>${path}</string></dict></array></dict></plist>\n`;
	function collection(files: Record<string, string>): string {
		const dir = mkdtempSync(join(tmpdir(), "up-collected-"));
		for (const [rel, text] of Object.entries(files)) {
			mkdirSync(join(dir, rel, ".."), { recursive: true });
			writeFileSync(join(dir, rel), text);
		}
		return dir;
	}

	test("each label's entries come from its exported plist, with the guest home as $HOME", () => {
		const dir = collection({ "up/prefs-f1.plist": plist("/Users/dev/a.mp4") });
		expect(wallpaperOf(dir, ["f1"], "/Users/dev")).toEqual({
			f1: [{ displayID: 1, displayUUID: false, path: "$HOME/a.mp4" }],
		});
		expect(() => wallpaperOf(dir, ["f1", "f2"], "/Users/dev")).toThrow(
			"prefs-f2.plist",
		);
	});

	test("the guest home is the one login keychain path the collection lists", () => {
		const line = (u: string) =>
			`    "/Users/${u}/Library/Keychains/login.keychain-db"\n`;
		expect(
			guestHomeOf(
				collection({
					"out/keychain-f0.txt": line("dev"),
					"out/keychain-f1.txt": line("dev"),
				}),
			),
		).toBe("/Users/dev");
		expect(() =>
			guestHomeOf(
				collection({
					"out/keychain-f0.txt": line("dev"),
					"out/keychain-f1.txt": line("other"),
				}),
			),
		).toThrow("one guest home");
		expect(() =>
			guestHomeOf(collection({ "out/keychain-f0.txt": "none\n" })),
		).toThrow("one guest home");
	});

	test("a collection ties to a record only when every field derived from it is equal", () => {
		const r = record();
		const derived = {
			entries: r.entries,
			dirs: r.dirs,
			domain_changes: r.domain_changes,
			home_media: r.home_media ?? null,
		};
		expect(tieFailures(r, derived)).toEqual([]);
		expect(
			tieFailures(r, {
				...derived,
				home_media: { dirs: { Movies: 1 }, launches: {} },
			}),
		).toEqual(["home_media"]);
		// Key maps are tied key by key; home_media is one value.
		expect(tieFailures(r, { ...derived, entries: {} })).toEqual(
			Object.keys(r.entries).map((k) => `entries.${k}`),
		);
	});
});

describe("guest upgrade record regeneration", () => {
	const wallpaper = { f1: [{ displayID: 1, displayUUID: false }] };
	const derivedOf = (r: UpgradeRecord) => ({
		entries: r.entries,
		dirs: r.dirs,
		domain_changes: r.domain_changes,
		home_media: r.home_media ?? null,
	});

	test("the record gains the wallpaper entries and an archive pin marked as added at regeneration", () => {
		const r = record();
		const next = regeneratedRecord(r, derivedOf(r), wallpaper, "ab".repeat(32));
		expect(next.wallpaper).toEqual(wallpaper);
		expect(next.collection?.archive_sha256).toBe("ab".repeat(32));
		expect(next.collection?.pinned).toContain("regeneration");
		expect({ ...next, wallpaper: undefined, collection: undefined }).toEqual({
			...r,
			wallpaper: undefined,
			collection: undefined,
		});
	});

	test("a collection from another run is refused, naming each field it does not reproduce", () => {
		const r = record();
		const other = record();
		other.run = "up-u1b";
		other.home_media = { dirs: { Movies: 99 }, launches: { "1": 1 } };
		other.domain_changes = { "f0-f1": [] };
		expect(() =>
			regeneratedRecord(r, derivedOf(other), wallpaper, "ab".repeat(32)),
		).toThrow(/domain_changes\.s1-s2, domain_changes\.f0-f1, home_media$/);
	});
});

describe("guest upgrade regeneration tie with keys added after the records", () => {
	const derivedOf = (r: UpgradeRecord) => ({
		entries: r.entries,
		dirs: r.dirs,
		domain_changes: r.domain_changes,
		home_media: r.home_media ?? null,
	});
	const movies = { s1: null, s2: ["TV"] };

	test("the named list holds exactly dirs.Movies with the commit that added it", () => {
		expect(REGENERATION_ADDED_KEYS).toEqual({ "dirs.Movies": "b52813cd" });
	});

	test("a derived key on the named list is allowed, and the record keeps no such key", () => {
		const r = record();
		const d = { ...derivedOf(r), dirs: { ...r.dirs, Movies: movies } };
		expect(tieFailures(r, d, REGENERATION_ADDED_KEYS)).toEqual([]);
		const next = regeneratedRecord(r, d, {}, "ab".repeat(32));
		expect(next.dirs).toEqual(r.dirs);
		expect("Movies" in next.dirs).toBe(false);
	});

	test("an extra derived key off the list refuses, and so does any extra key in the strict tie", () => {
		const r = record();
		const music = { ...derivedOf(r), dirs: { ...r.dirs, Music: movies } };
		expect(tieFailures(r, music, REGENERATION_ADDED_KEYS)).toEqual([
			"dirs.Music",
		]);
		const withMovies = { ...derivedOf(r), dirs: { ...r.dirs, Movies: movies } };
		expect(tieFailures(r, withMovies)).toEqual(["dirs.Movies"]);
	});

	test("a key the record holds that the derivation lacks refuses", () => {
		const r = record();
		const { ".ssh": _gone, ...rest } = r.dirs;
		expect(
			tieFailures(r, { ...derivedOf(r), dirs: rest }, REGENERATION_ADDED_KEYS),
		).toEqual(["dirs..ssh"]);
		expect(() =>
			regeneratedRecord(
				r,
				{ ...derivedOf(r), dirs: rest },
				{},
				"ab".repeat(32),
			),
		).toThrow("dirs..ssh");
	});
});
