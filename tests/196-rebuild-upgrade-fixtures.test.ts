import { afterEach, describe, expect, test } from "bun:test";
import {
	mkdirSync,
	mkdtempSync,
	readFileSync,
	realpathSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	machinePrivacyContext,
	privacyFindings,
} from "../scripts/lib/rebuild-data";
import {
	blockSwift,
	FIXTURE_RECORD,
	fixtureRecord,
	fixtureWorkDir,
	manifestDigest,
} from "../scripts/rebuild/62-fixture-home";
import { appCommit } from "../scripts/rebuild/lib/exit-data";
import {
	buildFixture,
	type ManifestEntry,
	manifestOf,
} from "../scripts/rebuild/lib/upgrade-fixture";

// The populated 1.313 home that the guest runs start from and that the
// upgrade run replaces 1.313 on (_docs/16-rebuild.md → Upgrade from 1.313).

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

function build(): { home: string; entries: ManifestEntry[] } {
	const home = join(tempDir("yen-upgrade-home-"), "home");
	buildFixture(home, blockSwift(repoRoot));
	return { home, entries: manifestOf(home) };
}

const committed = () => readFileSync(join(repoRoot, FIXTURE_RECORD), "utf8");

describe("synthetic 1.313 home", () => {
	test("two builds give the committed manifest", () => {
		const a = build().entries;
		expect(a.length).toBeGreaterThan(0);
		expect(build().entries).toEqual(a);
		expect(fixtureRecord(appCommit(repoRoot), a)).toBe(committed());
	});

	test("negative control: one changed byte changes the digest", () => {
		const { home, entries } = build();
		writeFileSync(join(home, ".zshrc"), "# another zshrc\n");
		expect(manifestDigest(manifestOf(home))).not.toBe(manifestDigest(entries));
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
	test("neither the record nor a fixture file names a real person, machine or credential", () => {
		const { home, entries } = build();
		const files = entries.filter((e) => e.kind === "file");
		expect(files.length).toBeGreaterThan(0);
		const found = files.flatMap((entry) =>
			leaks(
				readFileSync(join(home, entry.path), "latin1").replaceAll(
					home,
					"$HOME",
				),
				entry.path,
			),
		);
		expect([...found, ...leaks(committed(), FIXTURE_RECORD)]).toEqual([]);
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
