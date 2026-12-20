import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
	ISOLATION_STEPS,
	type IsolationFacts,
	judgeIsolation,
} from "../scripts/rebuild/101-guest-isolation";

const RELEASE_PLIST =
	"FAIL|run-guard|after|operator root changed: $HOME/Library/Preferences/com.yenchat.yen.plist";

/** A run in which every case and every negative control came out as the plan expects. */
function clean(): IsolationFacts {
	return {
		plan: {
			receipt: "RAN|run-guard|check-plan backends=1",
			show_config: "17",
		},
		phases: {
			running: { plugin_loaded: false, after_passed: true, after: ["RAN"] },
			docked: { plugin_loaded: true, after_passed: true, after: ["RAN"] },
		},
		keychain_unchanged: true,
		pasteboard_unchanged: true,
		nc1: { plugin_loaded: true, after_passed: false, after: [RELEASE_PLIST] },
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
			icon: "isolated",
			includes: "refused",
			clipboard: "own",
			findings: [],
		});
	});

	test("a verify-copy phase that changed the release domain is not isolated", () => {
		const f = clean();
		f.phases.docked = {
			plugin_loaded: true,
			after_passed: false,
			after: [RELEASE_PLIST],
		};
		expect(judgeIsolation(f).icon).toBe("not-isolated");
	});

	test("a release copy whose plug-in never loaded, or whose change the guard missed, settles nothing", () => {
		const unloaded = clean();
		unloaded.nc1 = { plugin_loaded: false, after_passed: true, after: ["RAN"] };
		expect(judgeIsolation(unloaded).icon).toBe("not-settled");
		const missed = clean();
		missed.nc1 = { plugin_loaded: true, after_passed: true, after: ["RAN"] };
		expect(judgeIsolation(missed).icon).toBe("not-settled");
		const other = clean();
		other.nc1 = {
			plugin_loaded: true,
			after_passed: false,
			after: ["FAIL|run-guard|after|operator root changed: $HOME/.zshrc"],
		};
		expect(judgeIsolation(other).icon).toBe("not-settled");
	});

	test("a verify-copy phase that failed for another reason settles nothing and is a finding", () => {
		const f = clean();
		f.phases.running = {
			plugin_loaded: false,
			after_passed: false,
			after: ["FAIL|run-guard|after|operator root changed: $HOME/.zshrc"],
		};
		const judged = judgeIsolation(f);
		expect(judged.icon).toBe("not-settled");
		expect(judged.findings).toEqual([
			"running: the run guard failed: FAIL|run-guard|after|operator root changed: $HOME/.zshrc",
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

	test("each other negative control must fail for its own reason", () => {
		const f = clean();
		f.nc3.after = [f.nc3.after[0] as string];
		f.nc4.pid = "";
		f.nc5.plan = ["RAN|run-guard|check-plan backends=2"];
		f.keychain_unchanged = false;
		expect(judgeIsolation(f).findings).toEqual([
			"nc3: the guard did not name both the control copy and the canary",
			"nc4: the target guard did not refuse the decoy pid and the decoy bundle",
			"nc5: the plan guard did not refuse two backends on one session folder",
			"the decoy keychain item changed",
		]);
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
});
