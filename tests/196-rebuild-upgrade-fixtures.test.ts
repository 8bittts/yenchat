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
	readCoverage,
} from "../scripts/rebuild/63-upgrade-acceptance";
import {
	SHIPPING_RECORD,
	shippingRecord,
} from "../scripts/rebuild/64-shipping-commits";
import {
	MIRROR_DIR,
	mirrorCorpus,
	readSourceRows,
} from "../scripts/rebuild/lib/upgrade-corpus";
import { extractState } from "../scripts/rebuild/lib/upgrade-extract";
import {
	buildFixture,
	fixtureCoverage,
	type ManifestEntry,
	manifestOf,
} from "../scripts/rebuild/lib/upgrade-fixture";
import {
	DECISIONS,
	isProductPath,
	productCommits,
	shippingFindings,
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
}

const mirrorPresent = () =>
	existsSync(join(repoRoot, MIRROR_DIR, "src/config/Config.zig"));

/** The mirror texts, or null when the vendor tree is absent and that is allowed. */
function mirrorTexts(): Map<string, string> | null {
	if (!mirrorPresent()) {
		expect(process.env.YEN_ALLOW_MISSING_VENDOR_TREE).toBe("1");
		return null;
	}
	const corpus = mirrorCorpus(repoRoot, readSourceRows(repoRoot));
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
			if (!mirrorPresent()) {
				expect(process.env.YEN_ALLOW_MISSING_VENDOR_TREE).toBe("1");
				return;
			}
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
		const output = acceptanceOutput(appCommit(repoRoot), ups, coverage);
		expect(output.rowsText).toBe(text(ACCEPTANCE_ROWS));
		expect(output.recordText).toBe(text(ACCEPTANCE_RECORD));
		const upg = readRows(repoRoot, ACCEPTANCE_ROWS);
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
		expect(new Set(upg.map((row) => row.status))).toEqual(new Set(["pending"]));
		// Negative control: a guarded row without fixture coverage stops the generator.
		const partial = { ...coverage };
		delete partial[String(guarded[0]?.id)];
		expect(() => acceptanceRows(ups, partial)).toThrow(
			"has no fixture coverage",
		);
	});

	test("each compatibility path that reaches the floor has one acceptance row, and a below-floor path has none", () => {
		const ups = readRows(repoRoot, STATE_ROWS);
		const coverage = readCoverage(repoRoot);
		const upf = readRows(repoRoot, FLOOR_ROWS);
		const upg = readRows(repoRoot, ACCEPTANCE_ROWS);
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
			expect(rows[0]?.evidence).toBe(row.evidence);
		}
		// UPG-downgrade names a below-floor row in its reference text only.
		for (const row of below) expect(citing(row.id)).toEqual([]);
		// Negative control: relabeling one path changes the row count by one.
		const first = below[0] as Row;
		const flipped = upf.map((row) =>
			row.id === first.id ? { ...row, reach: "reaches-floor" } : row,
		);
		const withFlip = acceptanceRows(ups, coverage, flipped);
		expect(withFlip.length).toBe(upg.length + 1);
		expect(withFlip.map((u) => u.id)).toContain(
			`UPG-floor.${String(first.id).slice("UPF-".length)}`,
		);
		expect(acceptanceRows(ups, coverage, below).length).toBe(
			upg.length - reaching.length,
		);
	});
});

describe("synthetic 1.313 home", () => {
	function build(): { home: string; entries: ManifestEntry[] } {
		const home = join(tempDir("yen-upgrade-home-"), "home");
		buildFixture(home, blockSwift(repoRoot));
		return { home, entries: manifestOf(home) };
	}

	test("two builds give the committed manifest and coverage", () => {
		const a = build();
		const b = build();
		expect(a.entries.length).toBeGreaterThan(0);
		expect(a.entries).toEqual(b.entries);
		const committed = json<FixtureRecordFile>(FIXTURE_RECORD);
		expect(a.entries).toEqual(committed.entries);
		const record = fixtureRecord(
			appCommit(repoRoot),
			a.entries,
			readRows(repoRoot, STATE_ROWS),
		);
		expect(record).toBe(text(FIXTURE_RECORD));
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
		const home = join(tempDir("yen-upgrade-privacy-"), "home");
		buildFixture(home, blockSwift(repoRoot));
		const entries = manifestOf(home).filter((e) => e.kind === "file");
		expect(entries.length).toBeGreaterThan(0);
		for (const entry of entries) {
			const content = readFileSync(join(home, entry.path), "latin1").replaceAll(
				home,
				"$HOME",
			);
			found.push(...leaks(content, entry.path));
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
});
