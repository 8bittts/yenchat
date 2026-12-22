// The host's expected Swift lists come from git's tracked files under the
// project's synchronized roots, because Xcode compiles every Swift file it
// finds there. A plan row is not needed for a file to be compiled, so a list
// from the plan alone fails a correct build after a file is added.

import { afterAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { lastOrder, loadPlan } from "../scripts/rebuild/53-tracked-host";
import {
	compiledSwift,
	targetFindings,
} from "../scripts/rebuild/54-tracked-build";
import { sourceListFindings } from "../scripts/rebuild/lib/candidate-root-audit";
import {
	ASSET_SYMBOLS,
	expectedSwift,
	GROUPS,
	HOST_DIR,
	type HostFile,
	PBXPROJ,
	trackedSources,
} from "../scripts/rebuild/lib/tracked-host";

const REPO = join(import.meta.dir, "..");
const scratch = mkdtempSync(join(tmpdir(), "yen-swift-lists-"));
afterAll(() => rmSync(scratch, { recursive: true }));

const APP = "yen-terminal/overlays/macos/Sources";
const UNIT = "yen-terminal/overlays/macos/Tests";

/** A git tree with one Swift file per synchronized root, all tracked. */
function tree(name: string): string {
	const root = join(scratch, name);
	for (const g of GROUPS) put(root, `${g.folder}/${g.key}.swift`);
	put(root, `${APP}/notes.txt`);
	git(root, ["init", "-q"]);
	git(root, ["add", "-A"]);
	return root;
}

function put(root: string, path: string): void {
	mkdirSync(dirname(join(root, path)), { recursive: true });
	writeFileSync(join(root, path), "// test\n");
}

function git(root: string, args: string[]): void {
	const r = spawnSync("git", args, { cwd: root, encoding: "utf8" });
	if (r.status !== 0) throw new Error(r.stderr);
}

/** Write the file lists Xcode writes, from every Swift file on disk under the roots. */
function build(root: string): string {
	const work = join(root, "../work", root.split("/").pop() as string);
	for (const target of new Set(GROUPS.map((g) => g.owner))) {
		const files = GROUPS.filter((g) => g.owner === target).flatMap((g) =>
			[...new Bun.Glob("**/*.swift").scanSync(join(root, g.folder))].map((p) =>
				join(root, g.folder, p),
			),
		);
		const list = `dd/Build/Intermediates.noindex/YEN.build/Debug/${target}.build/Objects-normal/arm64/${target}.SwiftFileList`;
		mkdirSync(dirname(join(work, list)), { recursive: true });
		writeFileSync(join(work, list), `${files.join("\n")}\n`);
	}
	return work;
}

function findings(root: string, plan: HostFile[] = []): string[] {
	return targetFindings(
		expectedSwift(trackedSources(root), plan, 5),
		compiledSwift(build(root), "Debug", root),
	).findings;
}

const planned = (path: string, order: number, targets = ["YEN"]): HostFile =>
	({ path, host: path, order, targets }) as unknown as HostFile;

describe("the expected Swift list of each target", () => {
	test("a tracked file is expected and compiled with no plan row", () => {
		const root = tree("equal");
		put(root, `${APP}/Added.swift`);
		put(root, `${UNIT}/AddedTests.swift`);
		git(root, ["add", "-A"]);
		const lists = expectedSwift(trackedSources(root), [], 5);
		expect(lists.get("YEN")).toContain(`${APP}/Added.swift`);
		expect(lists.get("YENTests")).toContain(`${UNIT}/AddedTests.swift`);
		expect(findings(root)).toEqual([]);
	});

	test("control: a file that is compiled and not tracked fails, named", () => {
		const root = tree("untracked");
		put(root, `${APP}/Stray.swift`);
		expect(findings(root)).toEqual([
			`YEN: compiled and not tracked: ${APP}/Stray.swift`,
		]);
	});

	test("control: a file that is tracked and not compiled fails, named", () => {
		const root = tree("absent");
		put(root, `${UNIT}/Gone.swift`);
		git(root, ["add", "-A"]);
		rmSync(join(root, UNIT, "Gone.swift"));
		expect(findings(root)).toEqual([
			`YENTests: tracked and not compiled: ${UNIT}/Gone.swift`,
		]);
	});

	test("a file the project's exceptions leave out of its target is not expected", () => {
		const root = tree("exception");
		const path = `${APP}/overlay-sources.swift`;
		const lists = (plan: HostFile[]) =>
			expectedSwift(trackedSources(root), plan, 5);
		expect(lists([planned(path, 9)]).get("YEN")).not.toContain(path);
		const both = lists([planned(path, 1, ["YEN", "YENTests"])]);
		expect(both.get("YEN")).toContain(path);
		expect(both.get("YENTests")).toContain(path);
	});

	test("a synchronized root with no tracked file fails", () => {
		const root = tree("empty");
		git(root, ["rm", "-rq", "--cached", UNIT]);
		expect(() => trackedSources(root)).toThrow(
			`${UNIT}: the synchronized root holds no tracked file`,
		);
		expect(() => trackedSources(join(scratch, "none"))).toThrow();
	});
});

describe("the candidate audit's compiled sources", () => {
	const expected = [`${APP}/A.swift`, ASSET_SYMBOLS];
	test("a source that is not expected is stale, and an expected one that no list holds is missing", () => {
		const derived =
			"host/dd/YEN.build/DerivedSources/GeneratedAssetSymbols.swift";
		expect(
			sourceListFindings([`src/${APP}/A.swift`, derived], expected),
		).toEqual([]);
		expect(
			sourceListFindings([derived, `src/${APP}/B.swift`], expected).map(
				(f) => `${f.where}: ${f.detail}`,
			),
		).toEqual([
			`src/${APP}/B.swift: compiled, but git tracks no such source for a built target`,
			`src/${APP}/A.swift: tracked for a built target, but not compiled`,
		]);
	});
});

describe("the committed tree", () => {
	test("the project's synchronized roots are the ones the lists use, with no membership exception", () => {
		const text = readFileSync(join(REPO, PBXPROJ), "utf8");
		const roots = [
			...text.matchAll(
				/isa = PBXFileSystemSynchronizedRootGroup;.* path = "?([^";]+)"?;/g,
			),
		].map((m) => join(HOST_DIR, m[1] as string));
		expect(roots.sort()).toEqual(GROUPS.map((g) => g.folder).sort());
		expect(text).not.toContain(
			"PBXFileSystemSynchronizedBuildFileExceptionSet",
		);
	});

	test("every tracked Swift file under a root is expected once, in the root's target", () => {
		const { plan, admission } = loadPlan(REPO);
		const tracked = trackedSources(REPO).filter((p) => p.endsWith(".swift"));
		const lists = expectedSwift(tracked, plan, lastOrder(admission));
		const all = [...lists.values()].flat().filter((p) => p !== ASSET_SYMBOLS);
		expect(all.sort()).toEqual(tracked.sort());
		expect(lists.get("YEN")).toContain(
			"yen-app/inherited/macos/Sources/App/main.swift",
		);
	});
});
