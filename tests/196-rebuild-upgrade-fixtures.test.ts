import { afterEach, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	realpathSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
	machinePrivacyContext,
	privacyFindings,
	type Row,
	sha256,
} from "../scripts/lib/rebuild-data";
import { isRetiredRow } from "../scripts/lib/rebuild-decisions";
import {
	appCommit,
	extractReference,
	readRows,
	STATE_RECORD,
	STATE_ROWS,
	stateOutput,
} from "../scripts/rebuild/60-persisted-state";
import {
	FLOOR,
	FLOOR_RECORD,
	FLOOR_ROWS,
	floorFindings,
	floorOutput,
	floorRows,
	trackedAt,
} from "../scripts/rebuild/61-below-floor";
import {
	blockSwift,
	FIXTURE_RECORD,
	fixtureRecord,
	fixtureWorkDir,
	manifestDigest,
} from "../scripts/rebuild/62-fixture-home";
import {
	ACCEPTANCE_RECORD,
	ACCEPTANCE_ROWS,
	acceptanceOutput,
	acceptanceRows,
	RULED_FLOOR,
	readCoverage,
	readFloorCoverage,
} from "../scripts/rebuild/63-upgrade-acceptance";
import {
	SHIPPING_RECORD,
	shippingRecord,
} from "../scripts/rebuild/64-shipping-commits";
import { DEFECTS } from "../scripts/rebuild/72-baseline-defects";
import { requireGeneratedPath } from "../scripts/rebuild/lib/generated-tree";
import { referenceReplayRoot } from "../scripts/rebuild/lib/reference-replay";
import {
	MIRROR_DIR,
	mirrorCorpus,
	readSourceRows,
} from "../scripts/rebuild/lib/upgrade-corpus";
import { extractState } from "../scripts/rebuild/lib/upgrade-extract";
import {
	buildFixture,
	FLOOR_COVERAGE,
	type FloorCoverage,
	fixtureCoverage,
	floorCoverageFindings,
	HOME_VARIANTS,
	type HomeContents,
	type HomeVariant,
	type ManifestEntry,
	manifestOf,
} from "../scripts/rebuild/lib/upgrade-fixture";
import { upgradeOutcomes } from "../scripts/rebuild/lib/upgrade-outcomes";
import {
	commitSurfaces,
	DECISIONS,
	type Decision,
	isProductPath,
	productCommits,
	shippingFindings,
	surfaceMap,
} from "../scripts/rebuild/lib/upgrade-shipping";
import {
	buildStateRows,
	type Roles,
} from "../scripts/rebuild/lib/upgrade-state";

// Phase 1 of the rebuild plan sets the upgrade floor: an upgrade accepts the
// state, config and live sessions of 1.313 and every later release, and
// nothing older (_docs/16-rebuild.md → Upgrade from 1.313). These tests
// recompute every committed upgrade file offline and give each check a
// negative control that must fail for its own reason.

const repoRoot = process.cwd();
const temps: string[] = [];

afterEach(() => {
	for (const dir of temps.splice(0))
		rmSync(dir, { recursive: true, force: true });
});

function tempDir(prefix: string): string {
	const dir = mkdtempSync(join(tmpdir(), prefix));
	temps.push(dir);
	return dir;
}

const GIT_ENV: NodeJS.ProcessEnv = {
	NODE_ENV: "test",
	PATH: process.env.PATH ?? "/usr/bin:/bin",
	GIT_AUTHOR_NAME: "Fixture",
	GIT_AUTHOR_EMAIL: "fixture@localhost",
	GIT_COMMITTER_NAME: "Fixture",
	GIT_COMMITTER_EMAIL: "fixture@localhost",
	GIT_CONFIG_NOSYSTEM: "1",
	GIT_CONFIG_GLOBAL: "/dev/null",
};

function git(dir: string, args: string[]): string {
	const result = spawnSync("git", ["-C", dir, ...args], {
		encoding: "utf8",
		env: GIT_ENV,
	});
	if (result.status !== 0)
		throw new Error(`git ${args.join(" ")}: ${result.stderr}`);
	return result.stdout.trim();
}

/** Commit one file change and return the new SHA. */
function commitFile(dir: string, path: string, text: string): string {
	mkdirSync(dirname(join(dir, path)), { recursive: true });
	writeFileSync(join(dir, path), text);
	git(dir, ["add", "--", path]);
	git(dir, ["commit", "-q", "--no-verify", "-m", `change ${path}`]);
	return git(dir, ["rev-parse", "HEAD"]);
}

const SLOW = 60_000;

function text(path: string): string {
	return readFileSync(join(repoRoot, path), "utf8");
}

function json<T>(path: string): T {
	return JSON.parse(text(path)) as T;
}

interface StateRecord {
	corpus: { tracked: number; mirror: number };
	tokens: Record<string, string[]>;
	roles: Roles;
	set_digest: string;
}

interface FixtureRecordFile {
	entries: ManifestEntry[];
	manifest_digest: string;
	preference_keys: string[];
	floor_coverage: Record<string, FloorCoverage>;
	variants: Partial<
		Record<
			HomeVariant,
			{
				entries: ManifestEntry[];
				manifest_digest: string;
				preference_keys: string[];
			}
		>
	>;
}

const mirrorPresent = (check: string) =>
	requireGeneratedPath(
		join(repoRoot, MIRROR_DIR, "src/config/Config.zig"),
		check,
		"run scripts/10-update-ghostty.sh",
	);

/** The reference's mirror texts: the replay at app.commit, never the live tree, as 61 reads them. */
function mirrorTexts(): Map<string, string> {
	const corpus = mirrorCorpus(
		referenceReplayRoot(repoRoot),
		readSourceRows(repoRoot),
	);
	expect(corpus.drifted).toEqual([]);
	expect(corpus.texts.length).toBeGreaterThan(0);
	return new Map(corpus.texts.map((t) => [t.path, t.text]));
}

function eprRows(): Row[] {
	const rows = readRows(repoRoot, "rebuild/rows/entry-preferences.jsonl");
	expect(
		rows.filter((row) => row.kind === "defaults-key").length,
	).toBeGreaterThan(0);
	return rows;
}

describe("committed upgrade sets", () => {
	test("each committed set hashes to the digest its record holds", () => {
		const pairs: [string, string][] = [
			[STATE_ROWS, json<StateRecord>(STATE_RECORD).set_digest],
			[FLOOR_ROWS, json<{ set_digest: string }>(FLOOR_RECORD).set_digest],
			[
				ACCEPTANCE_ROWS,
				json<{ set_digest: string }>(ACCEPTANCE_RECORD).set_digest,
			],
		];
		for (const [rows, digest] of pairs) {
			expect(text(rows).length).toBeGreaterThan(0);
			expect(sha256(text(rows))).toBe(digest);
			// Negative control: one changed byte no longer matches.
			expect(sha256(`${text(rows)} `)).not.toBe(digest);
		}
		const fixture = json<FixtureRecordFile>(FIXTURE_RECORD);
		expect(fixture.entries.length).toBeGreaterThan(0);
		expect(manifestDigest(fixture.entries)).toBe(fixture.manifest_digest);
	});

	test("the UPS set and its record regenerate from the committed tokens", () => {
		const record = json<StateRecord>(STATE_RECORD);
		expect(Object.keys(record.tokens).length).toBeGreaterThan(0);
		const output = stateOutput(
			appCommit(repoRoot),
			record.corpus,
			record.tokens,
			record.roles,
			eprRows(),
		);
		expect(output.findings).toEqual([]);
		expect(output.rowsText).toBe(text(STATE_ROWS));
		expect(output.recordText).toBe(text(STATE_RECORD));
	});

	test(
		"the reference sources name exactly the committed state tokens",
		() => {
			const record = json<StateRecord>(STATE_RECORD);
			if (!mirrorPresent("the state token check")) return;
			const extracted = extractReference(repoRoot);
			expect(extracted.corpus).toEqual(record.corpus);
			expect(extracted.tokens).toEqual(record.tokens);
			expect(extracted.roles).toEqual(record.roles);
		},
		SLOW,
	);

	test("negative control: a key or path added to a copy of the source has no row", () => {
		const record = json<StateRecord>(STATE_RECORD);
		const path =
			"yen-terminal/overlays/macos/Sources/Features/Scratchpad/ScratchpadStorage.swift";
		const original = trackedAt(repoRoot, appCommit(repoRoot))(path);
		expect(original).not.toBeNull();
		const copy = `${original}\nfunc upgradeFixtureOnly() {\n    UserDefaults.standard.set(true, forKey: "com.yenchat.yen.upgradeFixtureOnly")\n    _ = URL(fileURLWithPath: "/").appendingPathComponent(".local/state/yen/upgrade-fixture-only.json")\n}\n`;
		const added = extractState([{ path, lang: "swift", text: copy }]).tokens;
		const tokens = [
			...new Set([...Object.keys(record.tokens), ...added.keys()]),
		];
		const problems = buildStateRows(tokens, record.roles, eprRows()).findings;
		const missing = problems.filter(
			(f) => f.problem === "state token without a row",
		);
		expect(missing.map((f) => f.where).sort()).toEqual([
			"name:com.yenchat.yen.upgradeFixtureOnly",
			"path:.local/state/yen/upgrade-fixture-only.json",
			"pref:com.yenchat.yen.upgradeFixtureOnly",
		]);
	});

	test("negative control: a vanished token and an unrowed defaults key both fail", () => {
		const record = json<StateRecord>(STATE_RECORD);
		const tokens = Object.keys(record.tokens).filter(
			(token) => token !== "pref:SecureInput",
		);
		const stale = buildStateRows(tokens, record.roles, eprRows()).findings;
		expect(stale).toEqual([
			{
				where: "pref:SecureInput",
				problem: "classified token the sources no longer name",
			},
		]);
		const extra: Row = {
			id: "EPR-defaults.upgradeFixtureOnly",
			kind: "defaults-key",
			name: "upgradeFixtureOnly",
		};
		const unrowed = buildStateRows(Object.keys(record.tokens), record.roles, [
			...eprRows(),
			extra,
		]).findings;
		expect(unrowed).toEqual([
			{
				where: "EPR-defaults.upgradeFixtureOnly",
				problem: "defaults key without a UPS row",
			},
		]);
	});

	test(
		"the UPF set regenerates and every anchor still holds at app.commit",
		() => {
			const output = floorOutput(appCommit(repoRoot));
			expect(output.rowsText).toBe(text(FLOOR_ROWS));
			expect(output.recordText).toBe(text(FLOOR_RECORD));
			expect(FLOOR.length).toBeGreaterThan(0);
			const tracked = trackedAt(repoRoot, appCommit(repoRoot));
			const ups = readRows(repoRoot, STATE_ROWS);
			expect(floorFindings(tracked, mirrorTexts(), ups)).toEqual([]);
			// Negative control: an empty file loses every tracked anchor.
			const anchors = FLOOR.flatMap((e) => Object.keys(e.anchors)).filter(
				(file) => !file.startsWith(`${MIRROR_DIR}/`),
			);
			expect(anchors.length).toBeGreaterThan(0);
			expect(floorFindings(() => "", null, ups).length).toBe(anchors.length);
		},
		SLOW,
	);

	test("the UPG set regenerates and covers each must-carry and must-not-touch row once", () => {
		const ups = readRows(repoRoot, STATE_ROWS);
		const coverage = readCoverage(repoRoot);
		const floorCoverage = readFloorCoverage(repoRoot);
		const output = acceptanceOutput(
			appCommit(repoRoot),
			ups,
			coverage,
			floorCoverage,
			floorRows(),
			(rows) => upgradeOutcomes(repoRoot, rows),
		);
		expect(output.rowsText).toBe(text(ACCEPTANCE_ROWS));
		expect(output.recordText).toBe(text(ACCEPTANCE_RECORD));
		// A row a product decision retired keeps its citation as history and
		// covers nothing (`_docs/16-rebuild.md` → Retired rows).
		const all = readRows(repoRoot, ACCEPTANCE_ROWS);
		const upg = all.filter((row) => !isRetiredRow(row));
		expect(all.length - upg.length).toBe(3);
		const guarded = ups.filter((row) => row.carry !== "may-rebuild");
		expect(guarded.length).toBeGreaterThan(0);
		for (const row of guarded) {
			const citing = upg.filter(
				(u) =>
					(u.cites as string[]).length === 1 &&
					(u.cites as string[])[0] === row.id,
			);
			expect(citing.length).toBe(1);
		}
		const ids = upg.map((row) => row.id);
		expect(ids).toContain("UPG-live-session");
		expect(ids).toContain("UPG-downgrade");
		// The backlog names both outcomes; each is observed on the signed
		// candidate in a guest, so each is a signed-app row of its own.
		for (const id of ["UPG-kept-shell-cli", "UPG-release-config-path"]) {
			const row = upg.find((u) => u.id === id);
			expect(row?.check).toBe("signed-app");
			expect(row?.carry).toBe("must-carry");
			expect((row?.cites as string[] | undefined)?.length ?? 0).toBeGreaterThan(
				1,
			);
		}
		expect(
			String(upg.find((u) => u.id === "UPG-kept-shell-cli")?.expected),
		).toContain("next prompt");
		expect(
			String(upg.find((u) => u.id === "UPG-release-config-path")?.expected),
		).toContain("YEN_CONFIG_PATH");
		// The guest judge fills each outcome from the committed run records (lib/upgrade-outcomes.ts); no row fails and none is closed without a record.
		expect(new Set(upg.map((row) => row.status))).toEqual(
			new Set(["pass", "pending"]),
		);
		for (const row of upg.filter((u) => u.status === "pass"))
			expect(String(row.candidate_evidence)).toMatch(
				/^rebuild\/guest\/upgrade\/up-[a-z0-9]+\.json$/,
			);
		// Negative control: a guarded row without fixture coverage stops the generator.
		const partial = { ...coverage };
		delete partial[String(guarded[0]?.id)];
		expect(() => acceptanceRows(ups, partial, floorCoverage)).toThrow(
			"has no fixture coverage",
		);
	});

	test("each compatibility path that reaches the floor has one acceptance row, and a below-floor path has none", () => {
		const ups = readRows(repoRoot, STATE_ROWS);
		const coverage = readCoverage(repoRoot);
		const floorCoverage = readFloorCoverage(repoRoot);
		const upf = readRows(repoRoot, FLOOR_ROWS);
		const upg = readRows(repoRoot, ACCEPTANCE_ROWS).filter(
			(row) => !isRetiredRow(row),
		);
		const reaching = upf.filter((row) => row.reach === "reaches-floor");
		const below = upf.filter((row) => row.reach === "below-floor");
		expect(reaching.length).toBeGreaterThan(0);
		expect(below.length).toBeGreaterThan(0);
		const citing = (id: unknown) =>
			upg.filter((u) => (u.cites as string[]).includes(String(id)));
		for (const row of reaching) {
			const rows = citing(row.id);
			expect(rows.map((u) => u.id)).toEqual([
				`UPG-floor.${String(row.id).slice("UPF-".length)}`,
			]);
			expect(rows[0]?.carry).toBe("must-carry");
			// A row the guest judge passed was executed; a pending row keeps the path's evidence.
			expect(rows[0]?.evidence).toBe(
				rows[0]?.status === "pass" ? "executed" : row.evidence,
			);
		}
		// UPG-downgrade names a below-floor row in its reference text only.
		for (const row of below) expect(citing(row.id)).toEqual([]);
		// Negative control: relabeling one path changes the row count by one.
		const first = below[0] as Row;
		const flipped = upf.map((row) =>
			row.id === first.id ? { ...row, reach: "reaches-floor" } : row,
		);
		// A newly reaching row needs a floor coverage entry before it gets a row.
		expect(() => acceptanceRows(ups, coverage, floorCoverage, flipped)).toThrow(
			`${String(first.id)} has no floor coverage`,
		);
		const withEntry = {
			...floorCoverage,
			[String(first.id)]: {
				status: "phase2",
				form: "",
				fixtures: [],
				reason: "fixture",
			},
		};
		const withFlip = acceptanceRows(ups, coverage, withEntry, flipped);
		expect(withFlip.length).toBe(upg.length + 1);
		expect(withFlip.map((u) => u.id)).toContain(
			`UPG-floor.${String(first.id).slice("UPF-".length)}`,
		);
		expect(acceptanceRows(ups, coverage, floorCoverage, below).length).toBe(
			upg.length - reaching.length,
		);
	});

	test("a floor row whose 1.313 behavior the operator ruled a defect to fix expects the fix and names the defect row", () => {
		// The rows wait on a ruling ("1.313 may be wrong here") until a BDF row
		// with action fix links the floor row; then the candidate must show the
		// fix, and the BDF row is where the ruling is recorded.
		const ups = readRows(repoRoot, STATE_ROWS);
		const coverage = readCoverage(repoRoot);
		const floorCoverage = readFloorCoverage(repoRoot);
		const upg = readRows(repoRoot, ACCEPTANCE_ROWS);
		const reaching = new Set(
			readRows(repoRoot, FLOOR_ROWS)
				.filter((row) => row.reach === "reaches-floor")
				.map((row) => String(row.id)),
		);
		const fixes = DEFECTS.filter((d) => d.action === "fix");
		const ruled = Object.entries(RULED_FLOOR);
		expect(ruled.length).toBeGreaterThan(0);
		for (const [upf, entry] of ruled) {
			const row = upg.find((u) => u.id === `UPG-floor.${upf.slice(4)}`);
			expect(row?.expected).toContain(entry.defect);
			expect(row?.expected).not.toContain("1.313 may be wrong here");
			expect(row?.reference_evidence).toContain(`${entry.defect} (fix)`);
			expect(fixes.find((d) => d.id === entry.defect)?.links).toContain(upf);
		}
		// Every fix that links a floor row has a ruled outcome there.
		for (const d of fixes)
			for (const upf of (d.links as string[]).filter((l) => reaching.has(l)))
				expect(RULED_FLOOR[upf]?.defect).toBe(String(d.id));
		// Negative control: a ruled defect taken back to the operator stops the generator.
		const [upf, entry] = ruled[0] as [string, { defect: string }];
		const back = DEFECTS.map((d) =>
			d.id === entry.defect ? { ...d, action: "operator" } : d,
		);
		expect(() =>
			acceptanceRows(ups, coverage, floorCoverage, floorRows(), back),
		).toThrow(`${upf} names ${entry.defect}, which is not a fix that links it`);
		// Negative control: a ruling on a path below the floor is dead, and stops it.
		const sunk = floorRows().map((row) =>
			row.id === upf ? { ...row, reach: "below-floor" } : row,
		);
		expect(() => acceptanceRows(ups, coverage, floorCoverage, sunk)).toThrow(
			`${upf} is ruled, and reaches no floor row`,
		);
		// Negative control: a fix that links an unruled floor row stops it too.
		const open = [...reaching].find((id) => !RULED_FLOOR[id]) as string;
		const extra = [
			...DEFECTS,
			{ id: "BDF-test.synthetic", action: "fix", links: [open] },
		];
		expect(() =>
			acceptanceRows(ups, coverage, floorCoverage, floorRows(), extra),
		).toThrow(`BDF-test.synthetic fixes ${open}, which has no ruled outcome`);
	});
});

describe("synthetic 1.313 home", () => {
	function build(variant: HomeVariant = "current"): {
		home: string;
		entries: ManifestEntry[];
	} {
		const home = join(tempDir("yen-upgrade-home-"), "home");
		buildFixture(home, blockSwift(repoRoot), variant);
		return { home, entries: manifestOf(home) };
	}

	test("two builds of each home give the committed manifests and coverage", () => {
		const committed = json<FixtureRecordFile>(FIXTURE_RECORD);
		const homes = {} as Record<HomeVariant, ManifestEntry[]>;
		for (const variant of HOME_VARIANTS) {
			const a = build(variant);
			const b = build(variant);
			expect(a.entries.length).toBeGreaterThan(0);
			expect(a.entries).toEqual(b.entries);
			expect(manifestDigest(a.entries)).toBe(manifestDigest(b.entries));
			homes[variant] = a.entries;
		}
		expect(homes.current).toEqual(committed.entries);
		const older = committed.variants["older-forms"];
		expect(older).toBeDefined();
		expect(homes["older-forms"]).toEqual(older?.entries as ManifestEntry[]);
		expect(manifestDigest(homes["older-forms"])).toBe(
			older?.manifest_digest as string,
		);
		// The older forms change the home, so the two manifests differ.
		expect(older?.manifest_digest).not.toBe(committed.manifest_digest);
		const record = fixtureRecord(
			appCommit(repoRoot),
			homes,
			readRows(repoRoot, STATE_ROWS),
		);
		expect(record).toBe(text(FIXTURE_RECORD));
	});

	/** A built home's preference domain, read by macOS's own plist parser. */
	function preferencesOf(home: string): Record<string, unknown> {
		const result = spawnSync(
			"plutil",
			[
				"-convert",
				"json",
				"-o",
				"-",
				join(home, "Library/Preferences/com.yenchat.yen.plist"),
			],
			{ encoding: "utf8" },
		);
		expect(result.status).toBe(0);
		return JSON.parse(result.stdout) as Record<string, unknown>;
	}

	test("the older-forms home holds each older form the UPF rows describe", () => {
		const { home } = build("older-forms");
		const read = (path: string) => readFileSync(join(home, path), "utf8");
		const settings = read(
			"Library/Application Support/com.yenchat.yen/config.yen",
		);
		// UPF-config.prefixed-unbinds and UPF-config.split-opacity-drop.
		expect(settings).toMatch(/^keybind = global:[^=\n]+=unbind$/m);
		expect(settings).toMatch(/^unfocused-split-opacity = /m);
		// UPF-config.legacy-name: the XDG folder holds only the legacy name.
		expect(existsSync(join(home, ".config/yen/config.yen"))).toBe(false);
		const legacy = read(".config/yen/config");
		// UPF-config.renamed-keys: keys in the engine's compatibility map.
		for (const key of [
			"background-blur-radius",
			"scrollback-limit",
			"bold-is-bright",
			"cursor-invert-fg-bg",
		]) {
			expect(legacy).toMatch(new RegExp(`^${key} = `, "m"));
		}
		// Two keys convert by value: the old option name and the old boolean.
		expect(legacy).toMatch(/^macos-dock-drop-behavior = window$/m);
		expect(legacy).toMatch(/^copy-on-select = true$/m);
		const prefs = preferencesOf(home);
		// UPF-pref.expanded-services: General set, Build unset.
		for (const kind of ["Delivery", "Sound", "Volume"]) {
			expect(prefs[`YENNotification${kind}General`]).toBeDefined();
			expect(prefs[`YENNotification${kind}Build`]).toBeUndefined();
		}
		// UPF-settings.border-width-nearest: not a Thin, Regular or Thick segment.
		const width = prefs["com.yenchat.yen.windowBorder.width"];
		expect(typeof width).toBe("number");
		expect([1, 2, 4]).not.toContain(width);
		// UPF-pref.custom-icon-v1: a name string under the old key.
		expect(typeof prefs.CustomYENIcon).toBe("string");
		// UPF-wallpaper.schema-1-2: a v1 and a v2 record, neither with spaceIndex.
		const records = prefs["com.yenchat.yen.movingWallpaper.desktopFiles"] as
			| Record<string, unknown>[]
			| undefined;
		expect(
			prefs["com.yenchat.yen.movingWallpaper.persistenceSchemaVersion"],
		).toBe(2);
		expect(records?.length).toBe(2);
		for (const record of records ?? []) {
			expect(record.spaceIndex).toBeUndefined();
			expect(typeof record.path).toBe("string");
		}
		expect(records?.some((r) => r.displayUUID === undefined)).toBe(true);
		expect(records?.some((r) => typeof r.displayUUID === "string")).toBe(true);
		// The current home holds none of the older-forms-only changes.
		const current = preferencesOf(build("current").home);
		expect(current.YENNotificationVolumeBuild).toBeDefined();
		expect(current.CustomYENIcon).toBeUndefined();
	});

	function homeContents(
		record: FixtureRecordFile,
	): Record<HomeVariant, HomeContents> {
		const homes = {} as Record<HomeVariant, HomeContents>;
		for (const variant of HOME_VARIANTS) {
			const part = variant === "current" ? record : record.variants[variant];
			expect(part).toBeDefined();
			homes[variant] = {
				paths: new Set(part?.entries.map((e) => e.path)),
				keys: new Set(part?.preference_keys),
			};
		}
		return homes;
	}

	/** The home holds each named file and key, lacks each absent one, and the UPG text names them. */
	function expectHomeHolds(
		home: HomeContents,
		part: FloorCoverage["fixtures"][number],
		fixture: string,
	): void {
		expect(fixture).toContain(`Home ${part.home}:`);
		for (const file of part.files) expect(home.paths.has(file)).toBe(true);
		for (const key of part.keys) expect(home.keys.has(key)).toBe(true);
		for (const file of part.absent_files)
			expect(home.paths.has(file)).toBe(false);
		for (const key of part.absent_keys) expect(home.keys.has(key)).toBe(false);
		for (const name of [...part.files, ...part.keys])
			expect(fixture).toContain(name);
	}

	test("every UPG-floor row names a synthetic home it holds or carries capture steps", () => {
		const record = json<FixtureRecordFile>(FIXTURE_RECORD);
		const homes = homeContents(record);
		const reaching = readRows(repoRoot, FLOOR_ROWS).filter(
			(row) => row.reach === "reaches-floor",
		);
		const upg = new Map(
			readRows(repoRoot, ACCEPTANCE_ROWS).map((row) => [row.id, row]),
		);
		expect(reaching.length).toBeGreaterThan(0);
		let synthetic = 0;
		for (const row of reaching) {
			const id = String(row.id);
			const entry = record.floor_coverage[id];
			const fixture = String(
				upg.get(`UPG-floor.${id.slice("UPF-".length)}`)?.fixture,
			);
			expect(entry).toBeDefined();
			if (entry?.status !== "written") {
				expect(entry?.reason.length).toBeGreaterThan(0);
				expect(fixture.startsWith("Phase 2 capture: ")).toBe(true);
				continue;
			}
			synthetic += 1;
			expect(
				fixture.startsWith(`${FIXTURE_RECORD} floor_coverage ${id}:`),
			).toBe(true);
			for (const part of entry.fixtures) {
				expectHomeHolds(homes[part.home], part, fixture);
			}
		}
		expect(synthetic).toBeGreaterThan(0);
		expect(
			floorCoverageFindings(
				reaching.map((r) => ({ id: String(r.id), reach: String(r.reach) })),
				homes,
			),
		).toEqual([]);
	});

	test("negative control: a dropped file, a present absent key, and an uncovered or stray row each fail", () => {
		const record = json<FixtureRecordFile>(FIXTURE_RECORD);
		const rows = readRows(repoRoot, FLOOR_ROWS).map((r) => ({
			id: String(r.id),
			reach: String(r.reach),
		}));
		const legacy = ".config/yen/config";
		const dropped = homeContents(record);
		dropped["older-forms"].paths.delete(legacy);
		expect(floorCoverageFindings(rows, dropped)).toContainEqual({
			where: "UPF-config.renamed-keys (older-forms)",
			problem: `home lacks ${legacy}`,
		});
		const built = homeContents(record);
		built["older-forms"].keys.add("YENNotificationSoundBuild");
		expect(floorCoverageFindings(rows, built)).toContainEqual({
			where: "UPF-pref.expanded-services (older-forms)",
			problem: "home holds key YENNotificationSoundBuild",
		});
		const homes = homeContents(record);
		const missing = Object.fromEntries(
			Object.entries(FLOOR_COVERAGE).filter(
				([id]) => id !== "UPF-config.renamed-keys",
			),
		);
		expect(floorCoverageFindings(rows, homes, missing)).toEqual([
			{
				where: "UPF-config.renamed-keys",
				problem: "reaches-floor row without coverage",
			},
		]);
		const below = rows.find((r) => r.reach === "below-floor")?.id as string;
		const stray = {
			...FLOOR_COVERAGE,
			[below]: FLOOR_COVERAGE["UPF-config.renamed-keys"] as FloorCoverage,
		};
		expect(floorCoverageFindings(rows, homes, stray)).toEqual([
			{ where: below, problem: "coverage for no reaches-floor row" },
		]);
		// A built home missing a file fails the generator's record step too.
		const current = record.entries;
		const older = record.variants["older-forms"]?.entries ?? [];
		expect(() =>
			fixtureRecord(
				appCommit(repoRoot),
				{
					current,
					"older-forms": older.filter((e) => e.path !== legacy),
				},
				readRows(repoRoot, STATE_ROWS),
			),
		).toThrow(`home lacks ${legacy}`);
	});

	test("negative control: a guarded row without coverage or a missing file fails", () => {
		const paths = new Set(
			json<FixtureRecordFile>(FIXTURE_RECORD).entries.map((e) => e.path),
		);
		expect(paths.size).toBeGreaterThan(0);
		const unknown = fixtureCoverage(
			[{ id: "UPS-upgrade-fixture-only", carry: "must-carry" }],
			new Map(),
			paths,
		);
		expect(unknown.findings).toContainEqual({
			where: "UPS-upgrade-fixture-only",
			problem: "must-carry row without fixture coverage",
		});
		const lacking = fixtureCoverage(
			[{ id: "UPS-app-support.scratchpad", carry: "must-carry" }],
			new Map(),
			new Set(),
		);
		expect(lacking.findings).toContainEqual({
			where: "UPS-app-support.scratchpad",
			problem:
				"fixture lacks Library/Application Support/com.yenchat.yen/scratchpad.txt",
		});
	});
});

// Shapes of common credentials; built from parts so the file holds none.
const CREDENTIALS = [
	new RegExp(["AK", "IA[0-9A-Z]{16}"].join("")),
	new RegExp(["gh", "p_[A-Za-z0-9]{30,}"].join("")),
	new RegExp(["sk", "-[A-Za-z0-9_-]{24,}"].join("")),
	new RegExp(["-----BEGIN ", "[A-Z ]*PRIVATE KEY-----"].join("")),
];

function leaks(content: string, where: string): string[] {
	const found = privacyFindings(content, where, machinePrivacyContext()).map(
		(f) => `${f.where}: ${f.problem}`,
	);
	for (const pattern of CREDENTIALS) {
		if (pattern.test(content)) found.push(`${where}: credential`);
	}
	return found;
}

describe("privacy", () => {
	test("no committed upgrade file or fixture file names a real person, machine or credential", () => {
		const files = [
			STATE_ROWS,
			FLOOR_ROWS,
			ACCEPTANCE_ROWS,
			STATE_RECORD,
			FLOOR_RECORD,
			ACCEPTANCE_RECORD,
			FIXTURE_RECORD,
			SHIPPING_RECORD,
		];
		const found = files.flatMap((path) => leaks(text(path), path));
		for (const variant of HOME_VARIANTS) {
			const home = join(tempDir("yen-upgrade-privacy-"), "home");
			buildFixture(home, blockSwift(repoRoot), variant);
			const entries = manifestOf(home).filter((e) => e.kind === "file");
			expect(entries.length).toBeGreaterThan(0);
			for (const entry of entries) {
				const content = readFileSync(
					join(home, entry.path),
					"latin1",
				).replaceAll(home, "$HOME");
				found.push(...leaks(content, `${variant}:${entry.path}`));
			}
		}
		expect(found).toEqual([]);
	});

	test("negative control: a home path, an email and a key shape are caught", () => {
		const fake = ["AK", "IA", "ABCDEFGHIJKLMNOP"].join("");
		const sample = `/Users/someone-real/x mail ${["someone", "example.com"].join("@")} ${fake}`;
		const found = leaks(sample, "sample");
		expect(found).toContain("sample: home path");
		expect(found).toContain("sample: email address");
		expect(found).toContain("sample: credential");
	});
});

describe("fixture work folder", () => {
	test("refuses the home folder, the repository and a non-empty folder, also through a link", () => {
		const root = realpathSync(tempDir("yen-upgrade-work-"));
		const home = join(root, "home");
		const repo = join(root, "repo");
		const scratch = join(root, "scratch");
		for (const dir of [home, repo, scratch]) mkdirSync(dir);
		symlinkSync(home, join(scratch, "to-home"));
		symlinkSync(repo, join(scratch, "to-repo"));
		const check = (dir: string) => fixtureWorkDir(dir, home, repo);

		expect(check(join(scratch, "new"))).toBe(join(scratch, "new"));
		expect(() => check(undefined as unknown as string)).toThrow("is required");
		expect(() => check(join(home, "new"))).toThrow("outside the home folder");
		expect(() => check(home)).toThrow("outside the home folder");
		// The target does not exist yet, but its parent is a link into the home.
		expect(() => check(join(scratch, "to-home", "new", "deeper"))).toThrow(
			"outside the home folder",
		);
		expect(() => check(join(repo, "new"))).toThrow("outside the repository");
		expect(() => check(join(scratch, "to-repo", "new"))).toThrow(
			"outside the repository",
		);
		writeFileSync(join(scratch, "kept.txt"), "x\n");
		expect(() => check(scratch)).toThrow("empty or absent");
	});
});

describe("shipping-branch tracking", () => {
	test("the committed record lists each decided product commit after app.commit, and no decision skips an earlier one", () => {
		// A decision is keyed by a commit SHA, so the newest product commits
		// may stand without one; the strict form runs at each phase exit.
		const upg = readRows(repoRoot, ACCEPTANCE_ROWS);
		expect(upg.length).toBeGreaterThan(0);
		const { text, findings, product, undecided } = shippingRecord(
			repoRoot,
			appCommit(repoRoot),
			DECISIONS,
			upg,
		);
		expect(findings).toEqual([]);
		expect(readFileSync(join(repoRoot, SHIPPING_RECORD), "utf8")).toBe(text);
		const record = JSON.parse(text) as {
			commits: { commit: string }[];
			count: number;
			paths: string[];
			range: { from: string };
		};
		expect(record.range.from).toBe(appCommit(repoRoot));
		expect(record.paths.length).toBeGreaterThan(0);
		// Every decision is for a product commit in the range, and the record
		// holds exactly those; an undecided commit is counted, never recorded.
		expect(record.commits.map((c) => c.commit).sort()).toEqual(
			Object.keys(DECISIONS).sort(),
		);
		expect(record.count).toBe(Object.keys(DECISIONS).length);
		expect(product).toBe(record.count + undecided.length);
	});

	test("product paths are the shipped code, not rebuild data or docs", () => {
		expect(isProductPath("yen-cli/bin/yen")).toBe(true);
		expect(
			isProductPath(
				"yen-terminal/overlays/macos/Sources/App/AppDelegate.swift",
			),
		).toBe(true);
		expect(isProductPath("scripts/lib/overlay-branding.sh")).toBe(true);
		expect(isProductPath("scripts/48-vendor-zmx.sh")).toBe(true);
		expect(isProductPath("scripts/lib/rebuild-data.ts")).toBe(false);
		expect(isProductPath("_docs/16-rebuild.md")).toBe(false);
		expect(isProductPath("scripts/rebuild/60-persisted-state.ts")).toBe(false);
	});

	test("negative control: a new product commit without a decision fails in a temporary repository", () => {
		const dir = tempDir("yen-upgrade-ship-");
		git(dir, ["init", "-q", "-b", "main"]);
		const base = commitFile(dir, "README.md", "fixture\n");
		const product = commitFile(
			dir,
			"yen-cli/bin/yen",
			"#!/bin/sh\necho fixture\n",
		);
		const docsOnly = commitFile(dir, "_docs/notes.md", "docs\n");
		const commits = productCommits(dir, base);
		expect(commits.map((c) => c.commit)).toEqual([product]);
		expect(commits[0]?.paths).toEqual(["yen-cli/bin/yen"]);
		const upg = new Set(["UPG-config.app-support"]);

		// The phase-exit form fails on any product commit without a decision.
		const missing = shippingFindings(commits, {}, upg, true);
		expect(missing.map((f) => f.where)).toEqual([product]);
		expect(missing[0]?.problem).toContain("without an upgrade decision");
		// The every-run form lets the newest product commits stand...
		expect(shippingFindings(commits, {}, upg)).toEqual([]);
		// ...but a decision for a later commit may not skip an earlier one.
		const later = commitFile(dir, "yen-cli/bin/yen", "#!/bin/sh\necho two\n");
		const both = productCommits(dir, base);
		expect(both.map((c) => c.commit)).toEqual([product, later]);
		const skipping = { [later]: { upg: [], reason: "fixture" } };
		expect(shippingFindings(both, skipping, upg).map((f) => f.where)).toEqual([
			product,
		]);
		expect(shippingFindings(both, {}, upg)).toEqual([]);
		expect(shippingFindings(both, {}, upg, true).map((f) => f.where)).toEqual([
			product,
			later,
		]);

		const decided = {
			[product]: { upg: ["UPG-config.app-support"], reason: "" },
		};
		expect(shippingFindings(commits, decided, upg)).toEqual([]);

		const unknown = { [product]: { upg: ["UPG-nothing"], reason: "" } };
		expect(shippingFindings(commits, unknown, upg)[0]?.problem).toBe(
			"unknown UPG-nothing",
		);

		const empty = { [product]: { upg: [], reason: " " } };
		expect(shippingFindings(commits, empty, upg)[0]?.problem).toBe(
			"decision names no row and no reason",
		);

		const stray = { ...decided, [docsOnly]: { upg: [], reason: "docs" } };
		expect(shippingFindings(commits, stray, upg).map((f) => f.where)).toEqual([
			docsOnly,
		]);
	});

	test("negative control: a decision must name a row or give a reason for each upgrade surface its commit touches", () => {
		// The map comes from the rows: each UPS reader and writer and each UPF
		// source of an id a UPG row cites. A commit reaches a mirror file
		// through an overlay copy, a patch file, a plan entry or a patcher.
		const dir = tempDir("yen-upgrade-surface-");
		git(dir, ["init", "-q", "-b", "main"]);
		const plan = (target: string) =>
			`${JSON.stringify({
				"fixture-patch": {
					target,
					arguments: ["--old-block", "@$PATCHES_DIR/fixture.old"],
				},
			})}\n`;
		const phase = (target: string) =>
			`FIXTURE_ZIG="${target}"\nrun_overlay_util python3 "$REPO_ROOT/scripts/lib/fixture-fix.py" "$FIXTURE_ZIG"\n`;
		commitFile(
			dir,
			"scripts/lib/overlay-patch-plan.json",
			plan("ghostty/macos/Sources/Patched.swift"),
		);
		commitFile(
			dir,
			"scripts/lib/overlay-phases/07-patches.sh",
			phase("ghostty/src/fixed.zig"),
		);
		const base = commitFile(dir, "README.md", "fixture\n");
		const store = commitFile(
			dir,
			"yen-terminal/overlays/macos/Sources/Store.swift",
			"a\n",
		);
		const overlay = commitFile(
			dir,
			"yen-terminal/overlays/src/session.zig",
			"a\n",
		);
		const patchFile = commitFile(dir, "scripts/lib/patches/fixture.old", "a\n");
		const patcher = commitFile(dir, "scripts/lib/fixture-fix.py", "a\n");
		const retarget = commitFile(
			dir,
			"scripts/lib/overlay-patch-plan.json",
			plan("ghostty/macos/Sources/Other.swift"),
		);
		const plain = commitFile(dir, "yen-cli/bin/yen", "#!/bin/sh\n");
		const commits = productCommits(dir, base);

		const ups = [
			{
				id: "UPS-store",
				readers: ["yen-terminal/overlays/macos/Sources/Store.swift"],
				writers: [],
			},
			{
				id: "UPS-session",
				readers: [],
				writers: ["yen-terminal/ghostty/src/session.zig"],
			},
			{
				id: "UPS-fixed",
				readers: ["yen-terminal/ghostty/src/fixed.zig"],
				writers: [],
			},
			{ id: "UPS-uncited", readers: ["yen-cli/bin/yen"], writers: [] },
		];
		const upf = [
			{
				id: "UPF-patched",
				sources: ["yen-terminal/ghostty/macos/Sources/Patched.swift"],
			},
		];
		const upgRows = [
			{ id: "UPG-store", cites: ["UPS-store"] },
			{ id: "UPG-patched", cites: ["UPF-patched", "UPS-store"] },
			{ id: "UPG-fixed", cites: ["UPS-fixed"] },
			{ id: "UPG-session", cites: ["UPS-session"] },
		];
		const map = surfaceMap(ups, upf, upgRows);
		// A row no UPG row cites is no surface.
		expect([...map.ids].sort()).toEqual([
			"UPF-patched",
			"UPS-fixed",
			"UPS-session",
			"UPS-store",
		]);
		const touched = commitSurfaces(dir, commits, map);
		expect(touched).toEqual({
			[store]: ["UPS-store"],
			[overlay]: ["UPS-session"],
			[patchFile]: ["UPF-patched"],
			[patcher]: ["UPS-fixed"],
			// The plan entry changed, so both its old and new target count.
			[retarget]: ["UPF-patched"],
			[plain]: [],
		});

		const upg = new Set(upgRows.map((row) => row.id));
		const none = { upg: [], reason: "fixture" };
		const only = (commit: string, decision: Decision) =>
			shippingFindings(
				commits.filter((c) => c.commit === commit),
				{ [commit]: decision },
				upg,
				false,
				{ map, touched },
			);
		// A bare "none" for a commit that touches a surface fails.
		expect(only(store, none).map((f) => f.problem)).toEqual([
			"touches UPS-store, which no named row cites and no unchanged entry explains",
		]);
		expect(only(patchFile, none)).toHaveLength(1);
		expect(only(patcher, none)).toHaveLength(1);
		expect(only(overlay, none)).toHaveLength(1);
		// A named row that cites the surface, or a reason per id, passes.
		expect(only(store, { upg: ["UPG-store"], reason: "" })).toEqual([]);
		expect(only(patchFile, { upg: ["UPG-patched"], reason: "" })).toEqual([]);
		expect(
			only(store, {
				upg: [],
				reason: "fixture",
				unchanged: { "UPS-store": "same bytes" },
			}),
		).toEqual([]);
		// A named row that cites another surface does not cover this one.
		expect(only(store, { upg: ["UPG-fixed"], reason: "" })).toHaveLength(1);
		// An unchanged entry needs a reason, a real surface and a touch.
		expect(
			only(store, {
				upg: [],
				reason: "fixture",
				unchanged: { "UPS-store": " " },
			}).map((f) => f.problem),
		).toEqual(["unchanged UPS-store gives no reason"]);
		expect(
			only(plain, {
				upg: [],
				reason: "fixture",
				unchanged: { "UPS-store": "x" },
			}).map((f) => f.problem),
		).toEqual(["unchanged UPS-store is a surface the commit does not touch"]);
		expect(
			only(plain, {
				upg: [],
				reason: "fixture",
				unchanged: { "UPS-uncited": "x" },
			}).map((f) => f.problem),
		).toEqual(["unchanged UPS-uncited is not an upgrade surface"]);
		expect(only(plain, none)).toEqual([]);
	});

	test(
		"the committed surface map follows the rows, and each decision covers what its commit touches",
		() => {
			const map = surfaceMap(
				readRows(repoRoot, STATE_ROWS),
				readRows(repoRoot, FLOOR_ROWS),
				readRows(repoRoot, ACCEPTANCE_ROWS),
			);
			// Every UPG citation that names a UPS or UPF row is a surface, and each
			// surface has at least one file.
			for (const row of readRows(repoRoot, ACCEPTANCE_ROWS)) {
				for (const id of row.cites as string[])
					expect(map.ids.has(id)).toBe(true);
			}
			const withFiles = new Set([...map.files.values()].flat());
			for (const id of map.ids) expect(withFiles.has(id)).toBe(true);
			const commits = productCommits(repoRoot, appCommit(repoRoot));
			const touched = commitSurfaces(repoRoot, commits, map);
			const upg = new Set(
				readRows(repoRoot, ACCEPTANCE_ROWS).map((r) => String(r.id)),
			);
			const decided = commits.filter((c) => DECISIONS[c.commit]);
			expect(decided.length).toBeGreaterThan(0);
			expect(
				shippingFindings(decided, DECISIONS, upg, false, { map, touched }),
			).toEqual([]);
		},
		SLOW,
	);

	test("a decision names only defect rows that exist, and calls a ruling pending only while the row waits on the operator", () => {
		const actions = new Map(DEFECTS.map((d) => [String(d.id), d.action]));
		const named = (reason: string) => reason.match(/BDF-[\w.-]*\w/g) ?? [];
		/** Why one named defect does not match the reason that names it, or null. */
		const mismatch = (id: string, reason: string): string | null => {
			if (!actions.has(id)) return `${id} is no defect row`;
			const pending = /ruling pending/.test(reason);
			if (pending === (actions.get(id) === "operator")) return null;
			const says = pending ? "pending" : "decided";
			return `${id} is ${actions.get(id)}, and the reason says ${says}`;
		};
		const problems = (decisions: Record<string, Decision>) =>
			Object.entries(decisions).flatMap(([commit, d]) =>
				named(d.reason).flatMap((id) => {
					const why = mismatch(id, d.reason);
					return why ? [`${commit}: ${why}`] : [];
				}),
			);
		expect(
			Object.values(DECISIONS).some((d) => named(d.reason).length > 0),
		).toBe(true);
		expect(problems(DECISIONS)).toEqual([]);
		// Negative controls: an unknown id, and a pending ruling the row has settled.
		const fixed = DEFECTS.find((d) => d.action === "fix") as Row;
		expect(
			problems({ x: { upg: [], reason: "(BDF-app.no-such-row)" } }),
		).toEqual(["x: BDF-app.no-such-row is no defect row"]);
		expect(
			problems({
				x: {
					upg: [],
					reason: `(${String(fixed.id)}, operator ruling pending)`,
				},
			}),
		).toEqual([`x: ${String(fixed.id)} is fix, and the reason says pending`]);
	});

	test("a merge counts by its diff against its first parent, and an empty range lists nothing", () => {
		const dir = tempDir("yen-upgrade-merge-");
		git(dir, ["init", "-q", "-b", "main"]);
		const base = commitFile(dir, "README.md", "fixture\n");
		expect(productCommits(dir, base)).toEqual([]);

		git(dir, ["checkout", "-q", "-b", "side"]);
		const side = commitFile(dir, "yen-cli/bin/yen", "#!/bin/sh\necho side\n");
		git(dir, ["checkout", "-q", "main"]);
		const main = commitFile(dir, "scripts/lib/overlay-branding.sh", ":\n");
		git(dir, ["merge", "-q", "--no-ff", "-m", "merge the side branch", "side"]);
		const merge = git(dir, ["rev-parse", "HEAD"]);

		// The merge brings the side branch's file to main's first-parent line.
		// Against its second parent it would also name the file main changed.
		const commits = productCommits(dir, base);
		expect(commits.map((c) => c.commit).sort()).toEqual(
			[main, merge, side].sort(),
		);
		expect(commits.at(-1)).toEqual({
			commit: merge,
			subject: "merge the side branch",
			paths: ["yen-cli/bin/yen"],
		});
		expect(commits.find((c) => c.commit === side)?.subject).toBe(
			"change yen-cli/bin/yen",
		);
	});
});
