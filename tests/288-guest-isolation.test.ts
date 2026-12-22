import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
	ISOLATION_STEPS,
	type IsolationFacts,
	judgeIsolation,
	type Phase,
} from "../scripts/rebuild/101-guest-isolation";

const RELEASE_PLIST =
	"FAIL|run-guard|after|operator root changed: $HOME/Library/Preferences/com.yenchat.yen.plist";
const ZSHRC = "FAIL|run-guard|after|operator root changed: $HOME/.zshrc";
const ICON2 = "4f1c";

/** A guarded phase: the plug-in holders, the guard's lines and each icon key before and after. */
function phase(
	holders: string[],
	after: string[],
	icon: [string, string] = ["present", "present"],
	icon2: [string, string] = [ICON2, ICON2],
): Phase {
	return {
		plugin_holders: holders,
		after_passed: after.every((l) => !l.startsWith("FAIL")),
		after,
		keys: { CustomYENIcon: icon, CustomYENIcon2: icon2 },
	};
}

/** A run in which every case and every negative control came out as the plan expects. */
function clean(): IsolationFacts {
	return {
		plan: {
			receipt: "RAN|run-guard|check-plan backends=1",
			show_config: "17",
		},
		phases: {
			running: phase([], ["RAN"]),
			docked: phase(["/usr/libexec/dockhelper"], ["RAN"]),
		},
		keychain: { decoy: "added", unchanged: true, error: "" },
		pasteboard_unchanged: true,
		nc1: phase(
			["/usr/libexec/dockhelper"],
			[RELEASE_PLIST],
			["present", "absent"],
		),
		nc2: {
			plan: [
				"FAIL|run-guard|check-plan|verify: config-file /Users/Shared/yen-iso-include in /Users/Shared/ifx/n2/Library/Application Support/com.yenchat.yen/config.yen resolves outside the fixture home",
			],
			show_config: "23",
		},
		nc3: {
			after: [
				"FAIL|run-guard|after|control fixture changed: /Users/Shared/ifx/v-control-x/a",
				"FAIL|run-guard|after|canary (fixed-paths) changed: /Users/Shared/yen-run-guard-canary-x/canary",
			],
		},
		nc4: {
			pid: "pid 7 runs /System/Library/CoreServices/Dock.app/Contents/MacOS/Dock, not the main executable of /Users/Shared/iapps/verify/YENVerify.app",
			bundle:
				"refusing /Users/Shared/iapps/release/YEN.app: it carries the release identifier com.yenchat.yen on a shared Mac",
		},
		nc5: {
			plan: [
				"FAIL|run-guard|check-plan|backends verify and second both write /Users/Shared/ifx/v/.local/state/yen/zmx (session folder, session folder)",
			],
		},
		nc6: { pasteboard_changed: true },
	};
}

describe("the isolation judge reads only the run's facts", () => {
	test("a run where each case holds and each control fails for its reason settles every case", () => {
		expect(judgeIsolation(clean())).toEqual({
			domain: "isolated",
			icon: "isolated",
			icon2: "isolated",
			includes: "refused",
			clipboard: "own",
			keychain: "unchanged",
			findings: [],
		});
	});

	test("a verify-copy phase that removed CustomYENIcon from the release domain is not isolated for the domain and that key only", () => {
		const f = clean();
		f.phases.running = phase(
			["/usr/libexec/dockhelper"],
			[RELEASE_PLIST],
			["present", "absent"],
		);
		const judged = judgeIsolation(f);
		expect([judged.domain, judged.icon, judged.icon2]).toEqual([
			"not-isolated",
			"not-isolated",
			"isolated",
		]);
		expect(judged.findings).toEqual([]);
	});

	test("CustomYENIcon2 is judged from its own reading", () => {
		const changed = clean();
		changed.phases.docked = phase(
			["/usr/libexec/dockhelper"],
			[RELEASE_PLIST],
			["present", "present"],
			[ICON2, "9e2a"],
		);
		expect(judgeIsolation(changed).icon2).toBe("not-isolated");
		const unplanted = clean();
		unplanted.phases.running = phase(
			[],
			["RAN"],
			["present", "present"],
			["absent", "absent"],
		);
		expect(judgeIsolation(unplanted).icon2).toBe("not-settled");
	});

	test("a key not planted before a phase settles nothing for that key", () => {
		const f = clean();
		f.phases.docked = phase(
			["/usr/libexec/dockhelper"],
			["RAN"],
			["absent", "absent"],
		);
		expect(judgeIsolation(f).icon).toBe("not-settled");
	});

	test("a release copy whose plug-in never loaded, or whose change the guard or the key reading missed, settles nothing", () => {
		const unloaded = clean();
		unloaded.nc1 = phase([], [RELEASE_PLIST], ["present", "absent"]);
		expect(judgeIsolation(unloaded).domain).toBe("not-settled");
		expect(judgeIsolation(unloaded).icon).toBe("not-settled");
		const missed = clean();
		missed.nc1 = phase(
			["/usr/libexec/dockhelper"],
			["RAN"],
			["present", "absent"],
		);
		expect(judgeIsolation(missed).domain).toBe("not-settled");
		const kept = clean();
		kept.nc1 = phase(["/usr/libexec/dockhelper"], [RELEASE_PLIST]);
		expect(judgeIsolation(kept).icon).toBe("not-settled");
		const other = clean();
		other.nc1 = phase(
			["/usr/libexec/dockhelper"],
			[ZSHRC],
			["present", "absent"],
		);
		expect(judgeIsolation(other).domain).toBe("not-settled");
	});

	test("a verify-copy phase that failed for another reason settles nothing and is a finding", () => {
		const f = clean();
		f.phases.running = phase([], [ZSHRC]);
		const judged = judgeIsolation(f);
		expect(judged.domain).toBe("not-settled");
		expect(judged.findings).toEqual([
			`running: the run guard failed: ${ZSHRC}`,
		]);
	});

	test("an include is refused only when the guard names it and the engine would have read the decoy", () => {
		const loaded = clean();
		loaded.nc2.show_config = "17";
		expect(judgeIsolation(loaded).includes).toBe("not-settled");
		const unread = clean();
		unread.plan.show_config = "23";
		expect(judgeIsolation(unread).includes).toBe("not-settled");
		const other = clean();
		other.nc2.plan = [
			"FAIL|run-guard|check-plan|verify: XDG_STATE_HOME is not set",
		];
		expect(judgeIsolation(other).includes).toBe("not-settled");
	});

	test("the pasteboard is the guest's own only when it held still and a harness copy moved it", () => {
		const moved = clean();
		moved.pasteboard_unchanged = false;
		expect(judgeIsolation(moved).clipboard).toBe("not-settled");
		const blind = clean();
		blind.nc6.pasteboard_changed = false;
		expect(judgeIsolation(blind).clipboard).toBe("not-settled");
	});

	test("the keychain counts only when the decoy item was added", () => {
		const failed = clean();
		failed.keychain = {
			decoy: "failed",
			unchanged: true,
			error:
				"security: SecKeychainItemCreateFromContent: User interaction is not allowed.",
		};
		expect(judgeIsolation(failed).keychain).toBe("not-tested");
		expect(judgeIsolation(failed).findings).toEqual([]);
		const changed = clean();
		changed.keychain.unchanged = false;
		expect(judgeIsolation(changed).keychain).toBe("changed");
		expect(judgeIsolation(changed).findings).toEqual([
			"the decoy keychain item changed",
		]);
	});

	test("each other negative control must fail for its own reason", () => {
		const f = clean();
		f.nc3.after = [f.nc3.after[0] as string];
		f.nc4.pid = "";
		f.nc5.plan = ["RAN|run-guard|check-plan backends=2"];
		expect(judgeIsolation(f).findings).toEqual([
			"nc3: the guard did not name both the control copy and the canary",
			"nc4: the target guard did not refuse the decoy pid and the decoy bundle",
			"nc5: the plan guard did not refuse two backends on one session folder",
		]);
	});
});

describe("an app with no Dock tile plug-in", () => {
	test("the release copy's own write to its domain is control enough", () => {
		const f = clean();
		f.phases.running = phase([], ["RAN"]);
		f.phases.docked = phase([], ["RAN"]);
		f.nc1 = phase([], [RELEASE_PLIST]);
		expect(judgeIsolation(f).domain).toBe("isolated");
	});

	test("the check refuses a record whose verify copy wrote the release domain", () => {
		const r = spawnSync(
			process.execPath,
			["scripts/rebuild/101-guest-isolation.ts", "--check"],
			{ encoding: "utf8" },
		);
		// The committed record is one: its verify copy still had the plug-in.
		expect([r.status, r.stderr.includes("not-isolated")]).toEqual([1, true]);
	});
});

describe("the guest steps", () => {
	test("every step script parses as sh and ends with its marker", () => {
		expect(ISOLATION_STEPS.length).toBeGreaterThan(0);
		for (const s of ISOLATION_STEPS) {
			const parsed = spawnSync("/bin/sh", ["-n"], { input: s.script });
			expect({ name: s.name, status: parsed.status }).toEqual({
				name: s.name,
				status: 0,
			});
			expect(s.script).toContain(`echo "marker=${s.name}"`);
		}
	});

	test("each guarded phase plants both icon keys again and reads each before and after", () => {
		const names = ["iso-running", "iso-docked", "iso-nc1"];
		for (const name of names) {
			const s = ISOLATION_STEPS.find((x) => x.name === name)?.script ?? "";
			expect({ name, plants: s.includes("plant_icons") }).toEqual({
				name,
				plants: true,
			});
			for (const key of [
				"icon_before",
				"icon_after",
				"icon2_before",
				"icon2_after",
			])
				expect({ name, key, read: s.includes(`echo "${key}=`) }).toEqual({
					name,
					key,
					read: true,
				});
		}
	});
});

describe("the committed records", () => {
	test("each committed record's stored judgment is the judge's verdict on its facts", () => {
		const r = spawnSync(
			process.execPath,
			["scripts/rebuild/101-guest-isolation.ts", "--check"],
			{ encoding: "utf8" },
		);
		expect({ status: r.status, stderr: r.stderr }).toEqual({
			status: 0,
			stderr: "",
		});
		expect(r.stdout).toContain("RAN|guest-isolation|records=");
	});
});
