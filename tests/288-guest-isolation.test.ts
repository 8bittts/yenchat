import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
	copyFileSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
	ISOLATION_RECORD,
	ISOLATION_STEPS,
	type IsolationFacts,
	judgeIsolation,
	type Phase,
	recordFindings,
} from "../scripts/rebuild/101-guest-isolation";
import { readPins } from "../scripts/rebuild/lib/guest-survival-check";

const RELEASE_PLIST =
	"FAIL|run-guard|after|operator root changed: $HOME/Library/Preferences/com.yenchat.yen.plist";
const ZSHRC = "FAIL|run-guard|after|operator root changed: $HOME/.zshrc";

/** A guarded phase with the guard's lines. */
const phase = (...after: string[]): Phase => ({
	after_passed: after.every((l) => !l.startsWith("FAIL")),
	after,
});

/** A run in which every case and every negative control came out as the plan expects. */
function clean(): IsolationFacts {
	return {
		plan: {
			receipt: "RAN|run-guard|check-plan backends=1",
			show_config: "17",
		},
		running: phase("RAN"),
		keychain: { decoy: "added", unchanged: true, error: "" },
		pasteboard_unchanged: true,
		nc1: phase(RELEASE_PLIST),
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
			includes: "refused",
			clipboard: "own",
			keychain: "unchanged",
			findings: [],
		});
	});

	test("a verify copy that wrote the release domain is not isolated", () => {
		const f = clean();
		f.running = phase(RELEASE_PLIST);
		expect(judgeIsolation(f).domain).toBe("not-isolated");
		expect(judgeIsolation(f).findings).toEqual([]);
	});

	test("a release copy whose write the guard did not see settles nothing", () => {
		for (const nc1 of [phase("RAN"), phase(ZSHRC)])
			expect(judgeIsolation({ ...clean(), nc1 }).domain).toBe("not-settled");
	});

	test("a verify-copy phase that failed for another reason settles nothing and is a finding", () => {
		const f = clean();
		f.running = phase(ZSHRC);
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

describe("the check of a record", () => {
	const candidate = join("rebuild", "build", "candidate");
	const sources = [
		"rebuild/reference.json",
		"rebuild/captures/reference-artifact-files.jsonl",
		...readdirSync(candidate).map((name) => join(candidate, name)),
	];
	const exe = readPins(".").candidate.executable_sha256;

	/** The check's findings, without the path, on a record of these facts. */
	function found(f: IsolationFacts, over: Record<string, unknown> = {}) {
		const root = mkdtempSync(join(tmpdir(), "yen-isolation-"));
		try {
			for (const path of sources) {
				mkdirSync(join(root, dirname(path)), { recursive: true });
				copyFileSync(path, join(root, path));
			}
			mkdirSync(join(root, dirname(ISOLATION_RECORD)), { recursive: true });
			writeFileSync(
				join(root, ISOLATION_RECORD),
				JSON.stringify({
					cleanup: { deleted: true },
					copies: { release_exe_sha256: exe },
					facts: f,
					judgment: judgeIsolation(f),
					...over,
				}),
			);
			return recordFindings(root, []).map((l) =>
				l.split(": ").slice(1).join(": "),
			);
		} finally {
			rmSync(root, { recursive: true, force: true });
		}
	}

	test("passes one that settles every case, also with no keychain item", () => {
		expect(found(clean())).toEqual([]);
		const f = clean();
		f.keychain = { decoy: "failed", unchanged: true, error: "no" };
		expect(found(f)).toEqual([]);
	});

	test("refuses each case that is broken or not settled", () => {
		expect(found({ ...clean(), running: phase(RELEASE_PLIST) })).toEqual([
			"the release preference domain is not-isolated",
		]);
		expect(found({ ...clean(), nc1: phase("RAN") })).toEqual([
			"the release preference domain is not-settled",
		]);
		expect(found({ ...clean(), pasteboard_unchanged: false })).toEqual([
			"the pasteboard is not settled",
		]);
		expect(found({ ...clean(), nc2: { plan: [], show_config: "23" } })).toEqual(
			["the outside include is not settled"],
		);
		expect(found({ ...clean(), nc3: { after: [] } })).toHaveLength(1);
	});

	test("refuses another candidate, a clone left behind and an edited judgment", () => {
		expect(
			found(clean(), { copies: { release_exe_sha256: "0".repeat(64) } }),
		).toEqual(["not the pinned candidate"]);
		expect(found(clean(), { cleanup: {} })).toEqual(["the run left its clone"]);
		expect(
			found(clean(), {
				judgment: { ...judgeIsolation(clean()), clipboard: "not-settled" },
			}),
		).toEqual(["the stored judgment differs"]);
	});
});

test("the committed record", () => {
	expect(recordFindings(".", [])).toEqual([]);
});
