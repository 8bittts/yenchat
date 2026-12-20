import { afterAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import {
	SD_JUDGES,
	type SessionsHalf,
	sessionDirRowsFindingsOf,
	sessionDirRowsText,
} from "../scripts/rebuild/106-guest-session-dir";
import {
	judgeSessionDir,
	PLANTED,
	SD_DIR,
	SD_RECORDS,
	SD_RUNS,
	type SessionDirRecord,
	sessionDirFindings,
	sessionDirSteps,
} from "../scripts/rebuild/lib/guest-session-dir";
import type { ScfRow } from "../scripts/rebuild/lib/guest-sessions-ess";
import {
	CLI_FACTS,
	CLI_JOINT_ROWS,
} from "../scripts/rebuild/lib/guest-sessions-plan";

// S9m, the lead's rulings on the two session-directory rows. Q1
// (EPV-session-dir-private): one sessions-on run judges every clause it can
// and records each as a fact; the row stays pending until the foreign-owned
// file clause is judged, and it waits for "a person", because that clause
// needs root or a second account. Q2 (EPV-session-dir-modes): one row from two
// records, the 99 CLI run and this run; the row is pending while either is
// absent or names another candidate.

const ROOT = join(import.meta.dir, "..");
const COMMIT = "abc1234";
const FULL = `${COMMIT}${"0".repeat(33)}`;
const PRIVATE = "EPV-session-dir-private";
const MODES = "EPV-session-dir-modes";

const PLANT = {
	before_dir: "755",
	before_logs: "775",
	before_target: "755",
	before_file: "640",
	before_logfile: "600",
	bin_link: "yes",
};
const OBSERVED: Record<string, string> = {
	after_dir: "700",
	after_logs: "700",
	after_target: "755",
	after_file: "640",
	after_logfile: "600",
	bin_link: "yes",
	socket_count: "1",
	socket_gow: "0",
	pane_mode: "0700",
	shell_alive: "yes",
	shell_under_zmx: "yes",
	late: "yes",
};
const UNREPAIRED: Record<string, string> = {
	...OBSERVED,
	after_dir: "755",
	after_logs: "775",
	socket_count: "0",
	pane_mode: "unset",
	shell_under_zmx: "no",
};
const record = (
	id: string,
	over: Record<string, string> = {},
): SessionDirRecord => {
	const control = SD_RUNS[id]?.control ?? false;
	return {
		id,
		control,
		copy: { commit: COMMIT, version: "2.000", exe_sha256: "0".repeat(64) },
		steps: {
			"sd-plant": { ...PLANT },
			"sd-observe": { ...(control ? UNREPAIRED : OBSERVED), ...over },
			"sd-end": { ended: "yes" },
		},
	};
};
const holds = (r: SessionDirRecord) =>
	Object.fromEntries(judgeSessionDir(r).map((f) => [f.fact, f.holds]));

describe("the session-directory runs", () => {
	test("run the candidate with sessions on and the control with sessions off", () => {
		expect(SD_RUNS).toEqual({
			"sd-candidate": { control: false },
			"sd-control": { control: true },
		});
		expect(SD_RECORDS).toBe("rebuild/guest/session-dir");
	});

	test("plant the row's fixture: the directory 0755, logs/ 0775, a symlinked bin/ and two files", () => {
		expect(PLANTED).toEqual({
			dir: "755",
			logs: "775",
			target: "755",
			file: "640",
			logfile: "600",
		});
	});

	test("hold every clause the run observes in the candidate", () => {
		expect(holds(record("sd-candidate"))).toEqual({
			repaired: true,
			"link-skipped": true,
			"nothing-added": true,
			"session-kept": true,
			"app-modes": true,
		});
	});

	test("fail repaired when the directory or logs/ keeps a group or other bit", () => {
		expect(holds(record("sd-candidate", { after_dir: "750" })).repaired).toBe(
			false,
		);
		expect(holds(record("sd-candidate", { after_logs: "701" })).repaired).toBe(
			false,
		);
		expect(holds(record("sd-candidate", { after_dir: "" })).repaired).toBe(
			false,
		);
	});

	test("fail link-skipped when bin/ stops being a link or its target changes", () => {
		expect(
			holds(record("sd-candidate", { bin_link: "no" }))["link-skipped"],
		).toBe(false);
		expect(
			holds(record("sd-candidate", { after_target: "700" }))["link-skipped"],
		).toBe(false);
	});

	test("fail nothing-added when any planted item gains a bit", () => {
		for (const over of [
			{ after_file: "644" },
			{ after_logfile: "640" },
			{ after_target: "775" },
			{ after_dir: "757" },
			{ after_file: "" },
		])
			expect({
				over,
				holds: holds(record("sd-candidate", over))["nothing-added"],
			}).toEqual({ over, holds: false });
	});

	test("fail session-kept when the shell is not under zmx, has died, or never answered late", () => {
		for (const over of [
			{ shell_under_zmx: "no" },
			{ shell_alive: "no" },
			{ late: "no" },
		])
			expect({
				over,
				holds: holds(record("sd-candidate", over))["session-kept"],
			}).toEqual({ over, holds: false });
	});

	test("fail app-modes without ZMX_DIR_MODE=0700 in the session or with a writable socket", () => {
		for (const over of [
			{ pane_mode: "unset" },
			{ pane_mode: "0750" },
			{ socket_gow: "1" },
			{ socket_count: "0" },
			{ shell_under_zmx: "no" },
		])
			expect({
				over,
				holds: holds(record("sd-candidate", over))["app-modes"],
			}).toEqual({ over, holds: false });
	});

	test("let the control stand only when it reads the planted modes unchanged and no session", () => {
		const control = record("sd-control");
		expect(holds(control)).toMatchObject({
			repaired: false,
			"app-modes": false,
		});
		expect(sessionDirFindings(control, COMMIT)).toEqual([]);
		const why =
			"sd-control: the control does not read the planted modes unchanged without a session";
		expect(sessionDirFindings(record("sd-control", OBSERVED), COMMIT)).toEqual([
			why,
		]);
		expect(
			sessionDirFindings(record("sd-control", { after_logs: "700" }), COMMIT),
		).toEqual([why]);
		expect(
			sessionDirFindings(
				record("sd-control", { shell_under_zmx: "yes" }),
				COMMIT,
			),
		).toEqual([why]);
	});

	test("let a record stand only for the signed commit, the planted modes and a copy ended by SIGTERM", () => {
		const r = record("sd-candidate");
		expect(sessionDirFindings(r, COMMIT)).toEqual([]);
		r.copy.commit = "fffffff";
		r.steps["sd-plant"] = { ...PLANT, before_dir: "700" };
		r.steps["sd-end"] = { ended: "no" };
		expect(sessionDirFindings(r, COMMIT)).toEqual([
			"sd-candidate: the copy carries commit fffffff, not abc1234",
			"sd-candidate: the plant did not leave the planted modes",
			"sd-candidate: the copy did not end by SIGTERM",
		]);
	});
});

describe("the session-directory steps", () => {
	const steps = (control: boolean) =>
		sessionDirSteps("a".repeat(64), control ? "sd-control" : "sd-candidate");
	const scriptOf = (control: boolean, name: string) =>
		steps(control).find((s) => s.name === name)?.script ?? "";

	test("run tools, the copy, the plant, the launch, the observation and the end, in order", () => {
		expect(steps(false).map((s) => s.name)).toEqual([
			"sd-tools",
			"sd-app",
			"sd-plant",
			"sd-launch",
			"sd-observe",
			"sd-end",
		]);
	});

	test("turn sessions on only in the candidate", () => {
		expect(scriptOf(false, "sd-launch")).toContain(
			"com.yenchat.yen.persistentSessions -bool true",
		);
		expect(scriptOf(true, "sd-launch")).toContain(
			"com.yenchat.yen.persistentSessions -bool false",
		);
	});

	test("are valid sh, answer no prompt, send no Apple event and make no account", () => {
		for (const control of [false, true])
			for (const s of steps(control)) {
				const sh = spawnSync("/bin/sh", ["-n"], {
					input: s.script,
					encoding: "utf8",
				});
				expect({ step: s.name, status: sh.status }).toEqual({
					step: s.name,
					status: 0,
				});
				for (const banned of [
					"tccutil",
					"TCC.db",
					"tell application",
					"StrictHostKeyChecking",
					"sudo",
					"sysadminctl",
					"dscl",
					"chown",
				])
					expect({
						step: s.name,
						banned,
						found: s.script.includes(banned),
					}).toEqual({ step: s.name, banned, found: false });
			}
	});

	// The plant and the observation run here with a scratch home in place of
	// the guest's, and stand-ins for the pane's answers, so their shell reads
	// the modes the facts judge.
	const scratch: string[] = [];
	afterAll(() => {
		for (const d of scratch) rmSync(d, { recursive: true, force: true });
	});
	const drive = (script: string, home: string, sd: string) =>
		spawnSync("/bin/sh", ["-c", script.replaceAll(SD_DIR, sd)], {
			encoding: "utf8",
			env: {
				NODE_ENV: "test",
				HOME: home,
				PATH: "/usr/bin:/bin:/usr/sbin:/sbin",
			},
			timeout: 30_000,
		});
	const kv = (out: string) =>
		Object.fromEntries(
			out
				.split("\n")
				.filter((l) => l.includes("="))
				.map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1)]),
		);

	test("plant the fixture and read it back unchanged when nothing repairs it", () => {
		const home = mkdtempSync("/tmp/sdh-");
		const sd = mkdtempSync("/tmp/sds-");
		scratch.push(home, sd);
		const plant = drive(scriptOf(false, "sd-plant"), home, sd);
		expect(plant.status).toBe(0);
		expect(kv(plant.stdout)).toMatchObject({ ...PLANT, marker: "sd-plant" });
		const zmx = join(home, ".local/state/yen/zmx");
		const sock = spawnSync("perl", [
			"-MIO::Socket::UNIX",
			"-e",
			"IO::Socket::UNIX->new(Type => SOCK_STREAM(), Local => $ARGV[0], Listen => 1) or exit 1",
			join(zmx, "9C1D2E3F-4A5B-4C6D-8E7F-0A1B2C3D4E5F"),
		]);
		expect(sock.status).toBe(0);
		spawnSync("/bin/sh", [
			"-c",
			`mkdir -p "${sd}/out"; printf 'unset|%s\\n' "$$" > "${sd}/out/pane.txt"; : > "${sd}/out/late.txt"; chmod 0700 "${zmx}"; chmod 0700 "${zmx}/logs"`,
		]);
		const observe = drive(scriptOf(false, "sd-observe"), home, sd);
		expect(observe.status).toBe(0);
		const seen = kv(observe.stdout);
		expect(seen).toMatchObject({
			after_dir: "700",
			after_logs: "700",
			after_target: "755",
			after_file: "640",
			after_logfile: "600",
			bin_link: "yes",
			socket_count: "1",
			pane_mode: "unset",
			shell_under_zmx: "no",
			late: "yes",
			marker: "sd-observe",
		});
		expect(["0", "1"]).toContain(seen.socket_gow ?? "");
	});
});

describe("the rows of the session-directory run", () => {
	const path = "rebuild/rows/entry-privacy.jsonl";
	const text = readFileSync(join(ROOT, path), "utf8");
	const rowOf = (out: string, id: string) =>
		out
			.trim()
			.split("\n")
			.map(
				(l) =>
					JSON.parse(l) as {
						id: string;
						status: string;
						notes?: string;
						candidate_evidence: string | null;
					},
			)
			.find((r) => r.id === id);
	const cliRow = (run: string, result: string): ScfRow => ({
		run,
		session: "cli",
		stage: "run",
		fact: "session-dir-modes",
		result,
		cause: "none",
		observed: "dirmode.list 0700",
		record: `rebuild/guest/sessions/${run}.json`,
	});
	const cliHalf: SessionsHalf = {
		scf: [
			cliRow("se-cli-contracts", "holds"),
			cliRow("se-cli-contracts-control", "fails"),
		],
		notStanding: new Map(),
		cliCommit: FULL,
	};
	const noCli: SessionsHalf = {
		scf: [],
		notStanding: new Map([
			["se-cli-contracts", "awaits its first record: the CLI run"],
			["se-cli-contracts-control", "awaits its first record: the CLI run"],
		]),
		cliCommit: null,
	};
	const both = [record("sd-candidate"), record("sd-control")];

	test("map the CLI fact to the modes row it shares with this run", () => {
		expect(CLI_JOINT_ROWS).toEqual({ "session-dir-modes": MODES });
		expect(
			CLI_FACTS["session-dir-modes"]?.map((c) => `${c.label}=${c.expect}`),
		).toEqual([
			"dirmode.list=0700",
			"dirmode.attach=0700",
			"dirmode.kill=0700",
		]);
	});

	test("judge the private row's observed half here and wait for a person for the foreign-owned file", () => {
		expect(SD_JUDGES[PRIVATE]).toEqual({
			by: [
				{
					run: "sd-candidate",
					facts: ["repaired", "link-skipped", "nothing-added", "session-kept"],
				},
				{ run: "sd-control", facts: [] },
			],
			waits: {
				for: "a person",
				reason:
					"The foreign-owned-file clause needs a file another user owns in the directory, which takes root or a second account; both are the operator's.",
			},
		});
		const row = rowOf(sessionDirRowsText(text, both, COMMIT, cliHalf), PRIVATE);
		expect(row?.status).toBe("pending");
		expect(row?.notes).toStartWith("Pending: waits for a person.");
		expect(row?.notes).toContain("The observed half holds in sd-candidate");
	});

	test("judge the modes row from both records", () => {
		expect(SD_JUDGES[MODES]).toEqual({
			by: [
				{ run: "se-cli-contracts", facts: ["session-dir-modes"] },
				{ run: "se-cli-contracts-control", facts: [] },
				{ run: "sd-candidate", facts: ["app-modes"] },
				{ run: "sd-control", facts: [] },
			],
		});
	});

	test("keep the modes row pending while either record is absent or names another candidate", () => {
		const none = rowOf(sessionDirRowsText(text, [], COMMIT, noCli), MODES);
		expect(none?.status).toBe("pending");
		const cliOnly = rowOf(sessionDirRowsText(text, [], COMMIT, cliHalf), MODES);
		expect(cliOnly?.status).toBe("pending");
		expect(cliOnly?.notes).toContain("sd-candidate awaits its first record");
		const runOnly = rowOf(sessionDirRowsText(text, both, COMMIT, noCli), MODES);
		expect(runOnly?.status).toBe("pending");
		expect(runOnly?.notes).toContain(
			"se-cli-contracts awaits its first record",
		);
		const other = rowOf(
			sessionDirRowsText(text, both, COMMIT, {
				...cliHalf,
				cliCommit: `fffffff${"0".repeat(33)}`,
			}),
			MODES,
		);
		expect(other?.status).toBe("pending");
		expect(other?.notes).toContain(
			"sd-candidate names candidate abc1234, and se-cli-contracts names fffffff",
		);
		// Another candidate in the CLI record leaves the private row's half alone.
		expect(
			rowOf(
				sessionDirRowsText(text, both, COMMIT, {
					...cliHalf,
					cliCommit: `fffffff${"0".repeat(33)}`,
				}),
				PRIVATE,
			)?.notes,
		).toContain("The observed half holds in sd-candidate");
	});

	test("pass the modes row when both records stand for one candidate, citing each record", () => {
		const row = rowOf(sessionDirRowsText(text, both, COMMIT, cliHalf), MODES);
		expect(row?.status).toBe("pass");
		expect(row?.candidate_evidence).toBe(
			[
				"rebuild/guest/sessions/se-cli-contracts.json",
				"rebuild/guest/sessions/se-cli-contracts-control.json",
				"rebuild/guest/session-dir/sd-candidate.json",
				"rebuild/guest/session-dir/sd-control.json",
			].join(", "),
		);
	});

	test("change only the two rows", () => {
		const before = text.trim().split("\n");
		const out = sessionDirRowsText(text, both, COMMIT, cliHalf)
			.trim()
			.split("\n");
		expect(out).toHaveLength(before.length);
		for (const [i, line] of out.entries())
			if (
				!line.includes(`"id":"${PRIVATE}"`) &&
				!line.includes(`"id":"${MODES}"`)
			)
				expect(line).toBe(before[i] ?? "");
		expect(sessionDirRowsFindingsOf(ROOT)).toEqual([]);
	});

	test("has its two rows in the scripts readme", () => {
		const readme = readFileSync(
			join(ROOT, "scripts/00-scripts-readme.md"),
			"utf8",
		);
		expect(readme).toContain(
			"| `rebuild/106-guest-session-dir.ts --run <sd-run> --ssh <t> ...`",
		);
		expect(readme).toContain("| `rebuild/106-guest-session-dir.ts [--check]`");
	});
});
