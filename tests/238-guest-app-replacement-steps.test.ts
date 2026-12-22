import { afterAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	endAppScript,
	FACTS_PL,
	replaceScript,
	restoredOf,
	sampleScript,
	stageCandidateScript,
	stateOf,
	survivalRcFragment,
	trapScript,
} from "../scripts/rebuild/lib/guest-survival";

// The guest steps that end, sample and replace an installed app
// (`scripts/rebuild/lib/guest-survival.ts`). Runs that import them trust each
// step to touch only the process it recorded.

const temp = mkdtempSync(join(tmpdir(), "yen-238-"));
afterAll(() => rmSync(temp, { recursive: true, force: true }));

const ZMX = "zmx-0123456789abcdef";
const AT = "Mon Dec  7 10:00:00 2026";
const LATER = "Mon Dec  7 10:00:30 2026";
const T0 = Date.UTC(2026, 11, 7, 10, 0, 0) / 1000;

/** What the facts reader prints for the app PID and session in a process table. */
function facts(name: string, rows: string[], app: string, session: string) {
	const table = join(temp, name);
	writeFileSync(table, `${rows.join("\n")}\n`);
	const r = spawnSync(
		"perl",
		["-e", FACTS_PL, table, app, "700", "0", session, String(T0)],
		{
			encoding: "utf8",
			env: { NODE_ENV: "test", PATH: "/usr/bin:/bin", TZ: "UTC" },
		},
	);
	expect(r.status).toBe(0);
	return Object.fromEntries(
		r.stdout
			.split("\n")
			.filter((l) => l.includes("="))
			.map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1)]),
	);
}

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
		const s = facts(
			"ps.txt",
			[
				`  100     1 ${AT} /Applications/YEN.app/Contents/MacOS/yen`,
				`  110   100 ${AT} /usr/bin/login -flp dev /bin/bash --noprofile --norc -c exec -l '/Users/dev/.local/state/yen/zmx/bin/${ZMX}' attach S1 /bin/bash`,
				`  120   110 ${AT} -/Users/dev/.local/state/yen/zmx/bin/${ZMX} attach S1 /bin/bash`,
				`  600     1 ${AT} /Users/dev/.local/state/yen/zmx/bin/${ZMX} attach S1 /bin/bash`,
				`  700   600 ${LATER} -zsh`,
				`  800   110 ${AT} -/Users/dev/.local/state/yen/zmx/bin/${ZMX} attach S2 /bin/bash`,
			],
			"100",
			"S1",
		);
		expect(s).toMatchObject({
			app_alive: "yes",
			client_count: "1",
			client_pid: "120",
			client_same_build: "yes",
			client_under_app: "yes",
			clients_under_app: "1",
			daemon_name: ZMX,
			daemon_pid: "600",
			daemon_start: "0",
			shell_name: "zsh",
			shell_ppid: "600",
			shell_start: "30",
		});
	});

	test("the facts reader says no where the table says no", () => {
		const rows = [
			`  100     1 ${AT} /Applications/YEN.app/Contents/MacOS/yen`,
			`  600     1 ${AT} /Users/dev/.local/state/yen/zmx/bin/${ZMX} attach S1 /bin/bash`,
			`  700   600 ${AT} -zsh`,
			`  900     1 ${AT} /Users/dev/.local/state/yen/zmx/bin/zmx-fedcba9876543210 attach S3 /bin/bash`,
		];
		// A client outside the app's process tree, from another zmx copy.
		expect(facts("ps-no.txt", rows, "100", "S3")).toMatchObject({
			client_pid: "900",
			client_same_build: "no",
			client_under_app: "no",
			clients_under_app: "0",
		});
		// An app PID that is not in the table.
		expect(facts("ps-no.txt", rows, "999", "S1")).toMatchObject({
			app_alive: "no",
			app_name: "none",
			client_count: "0",
			client_pid: "none",
			daemon_alive: "yes",
		});
	});

	test("the parser refuses a preference line it cannot use", () => {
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
		expect(() => endAppScript("stop" as never, 1, "x")).toThrow(
			"unsafe end method",
		);
		expect(() => stageCandidateScript("short")).toThrow(
			"unsafe archive digest",
		);
		expect(() => survivalRcFragment("/tmp/$(id)")).toThrow("unsafe folder");
	});
});
