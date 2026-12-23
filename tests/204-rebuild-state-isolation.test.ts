import { describe, expect, test } from "bun:test";
import {
	chmodSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	injectedLaunchNames,
	isolatedOpenEnv,
	launchIsolationProblems,
	SHARED_MAC_ENV,
} from "../scripts/rebuild/lib/isolated-launch";
import {
	diffSnapshots,
	NATIVE_LANE_OWN_ROOTS,
	NATIVE_LANE_ROOTS,
	OPERATOR_ROOTS,
	snapshotLaneState,
	snapshotOperatorState,
} from "../scripts/rebuild/lib/operator-state";

// State isolation on a shared Mac (_docs/16-rebuild.md → State isolation): the
// operator's roots are hashed around a run, a native lane answers for its own
// Debug domain only, and a launch whose environment leaves the fixture home is
// refused. No test launches an app or touches the network.

const root = process.cwd();

describe("the operator-state snapshot hashes the extended roots", () => {
	test("a byte written under each new root is detected", () => {
		const home = mkdtempSync(join(tmpdir(), "iso-home-"));
		try {
			const added = [
				".ssh/config",
				".zshrc",
				".local/state/yen/ssh_cache/host",
				"Library/Preferences/com.yenchat.yen.debug.plist",
			];
			for (const rel of added) {
				mkdirSync(join(home, rel, ".."), { recursive: true });
				writeFileSync(join(home, rel), "fixture\n");
			}
			const before = snapshotOperatorState(home);
			expect(before.get(".bashrc")).toBe("absent");
			for (const rel of added) {
				writeFileSync(join(home, rel), "fixture!\n");
				expect(diffSnapshots(before, snapshotOperatorState(home))).toEqual([
					rel,
				]);
				writeFileSync(join(home, rel), "fixture\n");
			}
		} finally {
			rmSync(home, { recursive: true, force: true });
		}
	});

	test("a session's log counts every line but the engine's page capacity, which a busy terminal writes at any time", () => {
		const home = mkdtempSync(join(tmpdir(), "iso-log-"));
		const log = ".local/state/yen/zmx/logs/A.log";
		const capacity =
			"[1797999173] [debug] (page_list): adjusting page capacity=.{ .cols = 100 }\n";
		const connected =
			"[1797999111] [info] (default): client connected fd=9 total=1\n";
		try {
			mkdirSync(join(home, log, ".."), { recursive: true });
			const changed = (rel: string, first: string, added: string) => {
				writeFileSync(join(home, rel), first);
				const before = snapshotOperatorState(home);
				writeFileSync(join(home, rel), first + added);
				return diffSnapshots(before, snapshotOperatorState(home));
			};
			expect(changed(log, connected, capacity)).toEqual([]);
			expect(changed(log, connected, connected)).toEqual([log]);
			expect(changed(log, connected, `note ${capacity}`)).toEqual([log]);
			expect(changed(".zshrc", connected, capacity)).toEqual([".zshrc"]);
		} finally {
			rmSync(home, { recursive: true, force: true });
		}
	});
});

describe("a native lane does not fail on its own Debug domain", () => {
	const DEBUG_PLIST = "Library/Preferences/com.yenchat.yen.debug.plist";

	test("the lane roots are every operator root but the Debug domain", () => {
		expect(NATIVE_LANE_OWN_ROOTS).toEqual([DEBUG_PLIST]);
		expect([...NATIVE_LANE_ROOTS, ...NATIVE_LANE_OWN_ROOTS].sort()).toEqual(
			[...OPERATOR_ROOTS].sort(),
		);
		expect(NATIVE_LANE_ROOTS).not.toContain(DEBUG_PLIST);
	});

	test("a Debug-domain change fails the capture's diff, is only recorded by the lane's, and any other root still fails the lane's", () => {
		const home = mkdtempSync(join(tmpdir(), "iso-lane-home-"));
		try {
			for (const rel of OPERATOR_ROOTS) {
				mkdirSync(join(home, rel, ".."), { recursive: true });
				writeFileSync(join(home, rel), "fixture\n");
			}
			const touch = (rel: string, text: string) =>
				writeFileSync(join(home, rel), text);

			const capture = snapshotOperatorState(home);
			const lane = snapshotLaneState(home);
			touch(DEBUG_PLIST, "fixture!\n");
			expect(diffSnapshots(capture, snapshotOperatorState(home))).toEqual([
				DEBUG_PLIST,
			]);
			const after = snapshotLaneState(home);
			expect(diffSnapshots(lane.foreign, after.foreign)).toEqual([]);
			expect(diffSnapshots(lane.own, after.own)).toEqual([DEBUG_PLIST]);
			touch(DEBUG_PLIST, "fixture\n");

			for (const rel of NATIVE_LANE_ROOTS) {
				const before = snapshotLaneState(home);
				touch(rel, "fixture!\n");
				const changed = snapshotLaneState(home);
				expect(diffSnapshots(before.foreign, changed.foreign)).toEqual([rel]);
				expect(diffSnapshots(before.own, changed.own)).toEqual([]);
				touch(rel, "fixture\n");
			}
		} finally {
			rmSync(home, { recursive: true, force: true });
		}
	});

	test("a file that cannot be read stops the snapshot: a change in it would go unseen", () => {
		const home = mkdtempSync(join(tmpdir(), "iso-unreadable-"));
		const file = join(home, ".zshrc");
		try {
			writeFileSync(file, "fixture\n");
			chmodSync(file, 0o000);
			expect(() => snapshotOperatorState(home)).toThrow("permission denied");
		} finally {
			chmodSync(file, 0o600);
			rmSync(home, { recursive: true, force: true });
		}
	});

	test("the lane tool fails on the foreign roots only and records its own domain", () => {
		const source = readFileSync(
			join(root, "scripts/rebuild/50-native-lanes.ts"),
			"utf8",
		).replace(/\s+/g, "");
		expect(source).not.toContain("snapshotOperatorState(");
		expect(source).toContain(
			"constchanged=diffSnapshots(before.foreign,after.foreign);",
		);
		expect(source).toContain(
			"own_state:{roots:NATIVE_LANE_OWN_ROOTS,changed:ownChanged}",
		);
	});
});

describe("the runtime capture launches only with every redirect inside its fixture", () => {
	const template = SHARED_MAC_ENV;

	function fixtureHome(withConfig: boolean): string {
		const home = mkdtempSync(join(tmpdir(), "iso-launch-"));
		const support = join(home, "Library/Application Support/com.yenchat.yen");
		mkdirSync(support, { recursive: true });
		if (withConfig) writeFileSync(join(support, "config.yen"), "# fixture\n");
		return home;
	}

	test("the harness names are the shared-Mac variables plus the capture extras", () => {
		const names = injectedLaunchNames(template, [
			"YEN_RUN_GUARD_TOKEN",
			"YEN_P1_RUN",
			"P1_OUT",
			"ZDOTDIR",
		]);
		expect(names.has("YEN_TOKEN_USAGE_REPORT")).toBe(true);
		expect(names.has("YEN_RUN_GUARD_TOKEN")).toBe(true);
		expect(names.has("YEN_BIN_DIR")).toBe(false);
	});

	test("the launch environment redirects the config path, HOME, the XDG folders and CFFIXED_USER_HOME", () => {
		const home = fixtureHome(true);
		try {
			const args = isolatedOpenEnv(template, home, { P1_OUT: `${home}/out` });
			const expected: Record<string, string> = {
				CFFIXED_USER_HOME: home,
				HOME: home,
				XDG_CACHE_HOME: `${home}/.cache`,
				XDG_CONFIG_HOME: `${home}/.config`,
				XDG_STATE_HOME: `${home}/.local/state`,
			};
			for (const [name, value] of Object.entries(expected))
				expect(args).toContain(`${name}=${value}`);
			expect(args).toContain(
				`YEN_CONFIG_PATH=${home}/Library/Application Support/com.yenchat.yen/config.yen`,
			);
		} finally {
			rmSync(home, { recursive: true, force: true });
		}
	});

	test("a launch without the config redirect, with it aimed at a real home, or with no config file is refused", () => {
		const home = fixtureHome(true);
		const bare = fixtureHome(false);
		try {
			const env = Object.fromEntries(
				Object.entries(template).map(([k, v]) => [
					k,
					v.split("<fixture-home>").join(home),
				]),
			);
			const { YEN_CONFIG_PATH: _, ...withoutConfig } = env;
			expect(launchIsolationProblems(withoutConfig, template, home)).toContain(
				"YEN_CONFIG_PATH is not set",
			);
			expect(() =>
				isolatedOpenEnv(template, home, {
					YEN_CONFIG_PATH:
						"/Users/dev/Library/Application Support/com.yenchat.yen/config.yen",
				}),
			).toThrow("YEN_CONFIG_PATH points outside the fixture home");
			expect(() => isolatedOpenEnv(template, bare, {})).toThrow(
				"YEN_CONFIG_PATH names no file",
			);
		} finally {
			rmSync(home, { recursive: true, force: true });
			rmSync(bare, { recursive: true, force: true });
		}
	});
});
