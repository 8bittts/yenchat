import { describe, expect, test } from "bun:test";
import {
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type Row, sha256 } from "../scripts/lib/rebuild-data";
import {
	ISO_RECORD,
	ISO_ROWS,
	type IsoData,
	isolate,
	readIsoData,
} from "../scripts/rebuild/14-state-isolation";
import {
	injectedLaunchNames,
	isolatedOpenEnv,
	launchIsolationProblems,
	sharedMacTemplate,
} from "../scripts/rebuild/lib/isolated-launch";
import {
	ACCESSES,
	type Cell,
	PROFILES,
	type Profile,
} from "../scripts/rebuild/lib/isolation-data";
import {
	diffSnapshots,
	NATIVE_LANE_OWN_ROOTS,
	NATIVE_LANE_ROOTS,
	OPERATOR_ROOTS,
	snapshotLaneState,
	snapshotOperatorState,
} from "../scripts/rebuild/lib/operator-state";

// The Phase 2 state isolation design (_docs/16-rebuild.md → State
// isolation): every persisted location of the 1.313 reference and every other
// state class the plan names has one ISO row saying how a macOS guest, a
// second user and a shared Mac isolate it. The set must regenerate to the
// committed bytes, and each negative control below must fail for its own
// reason, so a generator that passes everything cannot hide here. No test
// launches an app or touches the network.

const root = process.cwd();
const data = readIsoData(root);

function committed(path: string): string {
	return readFileSync(join(root, path), "utf8");
}

function problems(
	input: IsoData = data,
	profiles: Profile[] = PROFILES,
): string[] {
	return isolate(input, profiles).findings.map(
		(f) => `${f.where}: ${f.problem}`,
	);
}

function profile(key: string): Profile {
	const found = PROFILES.find((p) => p.key === key);
	if (!found) throw new Error(`no profile ${key}`);
	return found;
}

/** The profiles with one profile's shared-Mac cell replaced. */
function withSharedMac(key: string, cell: Cell | undefined): Profile[] {
	return PROFILES.map((p) =>
		p.key === key
			? { ...p, cells: { ...p.cells, shared_mac: cell as Cell } }
			: p,
	);
}

describe("the committed state isolation set regenerates", () => {
	test("rows and record, byte for byte, with every citation re-checked", () => {
		const result = isolate(data);
		expect(result.findings).toEqual([]);
		expect(result.rowsText).toBe(committed(ISO_ROWS));
		expect(result.recordText).toBe(committed(ISO_RECORD));
		const record = JSON.parse(committed(ISO_RECORD)) as Row;
		expect(record.set_digest).toBe(sha256(committed(ISO_ROWS)));
	});

	test("every UPS row has exactly one ISO row", () => {
		const ids = isolate(data).rows.flatMap((row) => row.ups as string[]);
		expect(data.ups.length).toBeGreaterThan(0);
		expect(ids.sort()).toEqual(data.ups.map((row) => String(row.id)).sort());
	});

	test("every hash root the rows name is one the operator-state snapshot hashes", () => {
		const record = JSON.parse(committed(ISO_RECORD)) as {
			hash_list: { root: string; covered_by: string | null }[];
		};
		expect(record.hash_list.length).toBeGreaterThan(0);
		for (const entry of record.hash_list)
			expect(OPERATOR_ROOTS).toContain(entry.covered_by as string);
	});
});

describe("the generator fails closed", () => {
	test("a UPS row without an ISO row", () => {
		const input = {
			...data,
			ups: [
				...data.ups,
				{ id: "UPS-home.new-file", identity: "fixed: a new location" },
			],
		};
		expect(problems(input)).toContain("UPS-home.new-file: no ISO row");
	});

	test("a new preference of the running domain is covered, one of another identity is not", () => {
		const running = data.ups.find((row) => row.id === "UPS-pref.SecureInput");
		const input = {
			...data,
			ups: [
				...data.ups,
				{ ...running, id: "UPS-pref.NewRunningKey" },
				{ ...running, id: "UPS-pref.NewFixedKey", identity: "fixed: other" },
			],
		};
		const found = problems(input);
		expect(found).not.toContain("UPS-pref.NewRunningKey: no ISO row");
		expect(found).toContain("UPS-pref.NewFixedKey: no ISO row");
	});

	test("a profile that names an unknown UPS row", () => {
		const profiles = PROFILES.map((p) =>
			p.key === "keychain" ? { ...p, ups: [...p.ups, "UPS-keychain.gone"] } : p,
		);
		expect(problems(data, profiles)).toContain(
			"profile keychain: names unknown row UPS-keychain.gone",
		);
	});

	test("a citation whose line no longer holds the quoted text", () => {
		const cell = profile("app-support-swift").cells.shared_mac;
		const moved = {
			...cell,
			cites: [
				{
					kind: "line" as const,
					root: "app" as const,
					path: "yen-terminal/overlays/macos/Sources/Features/Scratchpad/ScratchpadStorage.swift",
					line: 25,
					text: "fileManager.urls(for: .applicationSupportDirectory, in: .userDomainMask).first",
				},
			],
		};
		const found = problems(data, withSharedMac("app-support-swift", moved));
		expect(
			found.some(
				(p) =>
					p.startsWith("ISO-app-support.scratchpad: shared_mac:") &&
					p.includes("ScratchpadStorage.swift:25 does not hold"),
			),
		).toBe(true);
	});

	test("an empty cell, a missing cell, and an override with no citation", () => {
		const base = profile("keychain").cells.shared_mac;
		expect(
			problems(data, withSharedMac("keychain", { ...base, how: "" })),
		).toContain("ISO-keychain.cursor-plan: empty cell shared_mac");
		expect(problems(data, withSharedMac("keychain", undefined))).toContain(
			"ISO-keychain.cursor-plan: empty cell shared_mac",
		);
		const bare = {
			mode: "override" as const,
			how: "Claimed without a source.",
			overrides: [
				{ kind: "env" as const, name: "SOME_DIR", value: "<fixture-home>" },
			],
		};
		expect(problems(data, withSharedMac("keychain", bare))).toContain(
			"ISO-keychain.cursor-plan: shared_mac: override cites no source",
		);
		const silent = { mode: "not-isolated" as const, how: "Reachable." };
		expect(problems(data, withSharedMac("keychain", silent))).toContain(
			"ISO-keychain.cursor-plan: shared_mac: not-isolated without a reason",
		);
	});

	test("an env override that no citation in its cell names", () => {
		const cell = profile("shell-startup").cells.shared_mac;
		const withHome = {
			...cell,
			overrides: [
				...(cell.overrides ?? []),
				{ kind: "env" as const, name: "HOME", value: "<fixture-home>" },
			],
		};
		expect(problems(data, withSharedMac("shell-startup", withHome))).toContain(
			"ISO-home.shell-startup: shared_mac: no citation names the env override HOME",
		);
		expect(problems(data, withSharedMac("shell-startup", cell))).toEqual([]);
	});

	test("the bash half of shell startup is listed as unredirected, and a misplaced or empty note fails", () => {
		const record = JSON.parse(isolate(data).recordText) as {
			shared_mac_unredirected: { id: string; mode: string; reason: string }[];
			harness: { shared_mac: { fixture: Record<string, string> } };
		};
		const shell = record.shared_mac_unredirected.find(
			(entry) => entry.id === "ISO-home.shell-startup",
		);
		expect(shell?.mode).toBe("override");
		expect(shell?.reason).toContain(".bashrc");
		expect(record.harness.shared_mac.fixture.shell).toStartWith("zsh");
		const cell = profile("shell-startup").cells.shared_mac;
		expect(
			problems(
				data,
				withSharedMac("shell-startup", { ...cell, unredirected: " " }),
			),
		).toContain("ISO-home.shell-startup: shared_mac: empty unredirected");
		const keychain = profile("keychain").cells.shared_mac;
		expect(
			problems(
				data,
				withSharedMac("keychain", { ...keychain, unredirected: "Something." }),
			),
		).toContain(
			`ISO-keychain.cursor-plan: shared_mac: unredirected on a ${keychain.mode} cell`,
		);
	});

	test("a shared-Mac path missing from the operator-state hash list", () => {
		const input = {
			...data,
			operatorRoots: data.operatorRoots.filter((r) => r !== ".ssh/config"),
		};
		expect(problems(input)).toContain(
			"profile ssh-config: shared-Mac path .ssh/config is missing from the operator-state hash list",
		);
	});

	test("a fixed com.yenchat.yen folder isolated by the bundle identifier alone", () => {
		const cell = profile("app-support-swift").cells.shared_mac;
		const idOnly = {
			...cell,
			overrides: [
				{
					kind: "bundle-id" as const,
					name: "CFBundleIdentifier",
					value: "com.yenchat.yenverify",
				},
			],
		};
		expect(
			problems(data, withSharedMac("app-support-swift", idOnly)),
		).toContain(
			"ISO-app-support.scratchpad: shared_mac: a fixed com.yenchat.yen name is isolated by the bundle identifier alone",
		);
	});

	test("a plan class with no row, and an empty UPS input", () => {
		const profiles = PROFILES.filter((p) => p.key !== "class.clipboard");
		expect(problems(data, profiles)).toContain(
			"class clipboard: a plan class with no ISO row",
		);
		expect(problems({ ...data, ups: [] })).toContain(
			"upgrade-state: no UPS rows to isolate",
		);
	});
});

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

	test("the lane tool fails on the foreign roots only and records its own domain", () => {
		const source = committed("scripts/rebuild/50-native-lanes.ts").replace(
			/\s+/g,
			"",
		);
		expect(source).not.toContain("snapshotOperatorState(");
		expect(source).toContain(
			"constchanged=diffSnapshots(before.foreign,after.foreign);",
		);
		expect(source).toContain(
			"own_state:{roots:NATIVE_LANE_OWN_ROOTS,changed:ownChanged}",
		);
		expect(source).toContain("if(changed.length>0){");
	});
});

describe("each access to the fixed config folder and the engine's HOME paths", () => {
	test("names variables the shared-Mac harness sets, and its citations hold", () => {
		const record = JSON.parse(committed(ISO_RECORD)) as {
			accesses: { key: string; yen_config_path_covers: boolean }[];
		};
		const keys = record.accesses.map((a) => a.key);
		for (const key of [
			"scratchpad",
			"settings-runtime-delete",
			"engine-default-xdg",
		])
			expect(keys).toContain(key);
		const uncovered = record.accesses
			.filter((a) => !a.yen_config_path_covers)
			.map((a) => a.key);
		expect(uncovered).toContain("scratchpad");
		expect(uncovered).toContain("engine-crash-records");
	});

	test("an access whose variable the harness does not set, or whose line moved, fails", () => {
		const scratch = ACCESSES.find((a) => a.key === "scratchpad");
		if (!scratch) throw new Error("no scratchpad access");
		const accesses = ACCESSES.map((a) =>
			a.key === "scratchpad"
				? {
						...a,
						redirected_by: ["YEN_SCRATCHPAD_DIR"],
						cites: [{ ...scratch.cites[0], line: 23 } as (typeof a.cites)[0]],
					}
				: a,
		);
		const found = isolate(data, PROFILES, undefined, accesses).findings.map(
			(f) => `${f.where}: ${f.problem}`,
		);
		expect(found).toContain(
			"access scratchpad: YEN_SCRATCHPAD_DIR is not in the shared-Mac harness environment",
		);
		expect(
			found.some(
				(p) =>
					p.startsWith("access scratchpad:") &&
					p.includes("ScratchpadStorage.swift:23 does not hold"),
			),
		).toBe(true);
	});
});

describe("the runtime capture launches only with every redirect inside its fixture", () => {
	const template = sharedMacTemplate(root);

	function fixtureHome(withConfig: boolean): string {
		const home = mkdtempSync(join(tmpdir(), "iso-launch-"));
		const support = join(home, "Library/Application Support/com.yenchat.yen");
		mkdirSync(support, { recursive: true });
		if (withConfig) writeFileSync(join(support, "config.yen"), "# fixture\n");
		return home;
	}

	test("the harness names are the isolation record plus the capture extras", () => {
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

	test("04-capture-runtime.ts builds its open environment only through the check", () => {
		const source = committed("scripts/rebuild/04-capture-runtime.ts");
		expect(source.replace(/\s+/g, "")).toContain(
			"isolatedOpenEnv(sharedMacTemplate(REPO_ROOT),fixture.home,",
		);
		expect(source).not.toContain('"--env",');
	});
});

describe("each harness rule takes the evidence of the run guards that prove it", () => {
	const RULE_IDS = [
		"ISO-rule.clean-launch-environment",
		"ISO-rule.control-fixture",
		"ISO-rule.no-real-provider-logs",
		"ISO-rule.operator-state-hash",
		"ISO-rule.processes-sockets",
		"ISO-rule.single-pty-writer",
		"ISO-rule.target-bundle-pid",
	];

	test("every harness rule cites its RGD rows, is executed, and says what remains", () => {
		const rows = isolate(data, PROFILES).rows.filter(
			(r) => r.row_kind === "rule",
		);
		expect(rows.map((r) => String(r.id)).sort()).toEqual(RULE_IDS);
		for (const row of rows) {
			const cited = data.guards
				.filter((g) => g.iso_rule === row.id)
				.map((g) => String(g.id));
			expect(cited.length).toBeGreaterThan(0);
			for (const id of cited) expect(String(row.notes)).toContain(id);
			expect(row.evidence).toBe("executed");
			expect(String(row.notes)).toMatch(
				/Partial: .+|The run guards prove all of it\./,
			);
		}
		const notes = (id: string) => String(rows.find((r) => r.id === id)?.notes);
		expect(notes("ISO-rule.no-real-provider-logs")).toContain(
			"a read of a provider log cannot be seen",
		);
		expect(notes("ISO-rule.clean-launch-environment")).toContain(
			"only inside a real 04-capture-runtime.ts run",
		);
		expect(notes("ISO-rule.processes-sockets")).toContain(
			"The run guards prove all of it.",
		);
	});

	test("a harness rule that no run guard proves, or one proven by an unexecuted guard, fails", () => {
		const without = {
			...data,
			guards: data.guards.filter(
				(g) => g.iso_rule !== "ISO-rule.control-fixture",
			),
		};
		expect(problems(without)).toContain(
			"ISO-rule.control-fixture: no run-guard row proves this rule",
		);
		const unexecuted = {
			...data,
			guards: data.guards.map((g) =>
				g.id === "RGD-write.control-fixture"
					? { ...g, evidence: "unverified" }
					: g,
			),
		};
		expect(problems(unexecuted)).toContain(
			"ISO-rule.control-fixture: RGD-write.control-fixture is unverified, not executed",
		);
		const rule = isolate(unexecuted, PROFILES).rows.find(
			(r) => r.id === "ISO-rule.control-fixture",
		);
		expect(rule?.evidence).toBe("unverified");
	});
});
