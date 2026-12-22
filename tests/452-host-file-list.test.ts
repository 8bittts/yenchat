// The tracked host has one list of the files it took from upstream,
// `rebuild/host/inherited-files.tsv` (`_docs/16-rebuild.md` → Upstream
// tracking for the tracked host): each line pins an upstream file and names
// the file YEN keeps for it. The Xcode project compiles whole folders, so
// git's tracked files are the list of what it builds, and no step order, no
// second list and no build record says it again.

import { afterAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { checkFindings, loadPlan } from "../scripts/rebuild/53-tracked-host";
import {
	projectProblem,
	throughProblem,
} from "../scripts/rebuild/54-tracked-build";
import {
	editEntries,
	IN_ENGINE,
	MANIFEST_TSV,
	type ManifestEntry,
	parseManifestTsv,
	refreshManifest,
	renderManifestTsv,
} from "../scripts/rebuild/lib/host-inherited";
import { gitBlobId } from "../scripts/rebuild/lib/tracked-diff";
import {
	agreementFindings,
	type HostFile,
	hostPlan,
	INHERITED_DIR,
	OVERLAYS,
	PBXPROJ,
} from "../scripts/rebuild/lib/tracked-host";
import { renderProject } from "../scripts/rebuild/lib/tracked-project";

const root = join(import.meta.dir, "..");
const read = (p: string) => readFileSync(join(root, p), "utf8");
const scratch = mkdtempSync(join(tmpdir(), "yen-452-"));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

function put(dir: string, path: string, text: string): void {
	mkdirSync(dirname(join(dir, path)), { recursive: true });
	writeFileSync(join(dir, path), text);
}

const TEXT = "let upstream = 1\n";
const PATH = "macos/Sources/A.swift";
const entry = (path: string, host: string): ManifestEntry => ({
	path,
	blob: gitBlobId(Buffer.from(TEXT)),
	host,
});
const COPY = entry(PATH, `${INHERITED_DIR}/${PATH}`);

/** The findings of a small host that lists `entries` and holds `files`. */
function findings(
	name: string,
	entries: ManifestEntry[],
	files: string[],
): string[] {
	const dir = join(scratch, name);
	mkdirSync(dir, { recursive: true });
	for (const f of files) put(dir, f, TEXT);
	const plan: HostFile[] = hostPlan(dir, entries, []);
	return agreementFindings({ root: dir, plan, tree: null });
}

describe("the committed list", () => {
	const list = parseManifestTsv(read(MANIFEST_TSV));

	test("is at the engine pin and names a file that exists for each line", () => {
		const pin = (
			JSON.parse(read("rebuild/reference.json")) as {
				engine: { commit: string };
			}
		).engine.commit;
		expect(list.revision).toBe(pin);
		expect(list.entries.length).toBeGreaterThan(200);
		for (const e of list.entries)
			if (e.host !== IN_ENGINE)
				expect(
					`${e.host} ${e.host.startsWith("yen-terminal/ghostty/") || existsSync(join(root, e.host))}`,
				).toBe(`${e.host} true`);
	});

	test("agrees with every copy, derivation and link of the host", () => {
		expect(checkFindings(root, null).findings).toEqual([]);
		expect(
			loadPlan(root).plan.filter((f) => f.cls.startsWith("inherited")).length,
		).toBeGreaterThan(150);
	});

	test("is not an input of the project, which the model alone renders", () => {
		expect(renderProject(loadPlan(root).model)).toBe(read(PBXPROJ));
	});

	test("is the only list: the step order, its records and the second list are gone", () => {
		for (const gone of [
			"scripts/rebuild/37-admission-order.ts",
			"scripts/rebuild/55-tracked-order.ts",
			"scripts/rebuild/lib/host-admission.ts",
			"scripts/rebuild/lib/tracked-order.ts",
			"rebuild/host/admission.json",
			"rebuild/host/inherited.json",
			"rebuild/rows/host-admission.jsonl",
			"rebuild/rows/host-inherited.jsonl",
			"rebuild/tracked/admission-builds.json",
			"rebuild/tracked/admission-deviations.json",
			"rebuild/tracked/host-build.json",
		])
			expect(`${gone} ${existsSync(join(root, gone))}`).toBe(`${gone} false`);
	});
});

describe("the host check reads the list", () => {
	test("control: a listed copy that exists passes", () => {
		expect(findings("good", [COPY], [COPY.host])).toEqual([]);
	});

	test("a listed file that the host does not hold fails", () => {
		expect(findings("missing", [COPY], [])).toEqual([
			`${PATH}: host copy missing at ${COPY.host}`,
		]);
	});

	test("a copy that no line lists fails", () => {
		const stray = `${INHERITED_DIR}/macos/Sources/Stray.swift`;
		expect(findings("stray", [COPY], [COPY.host, stray])).toEqual([
			`${stray}: file in the inherited folder that ${MANIFEST_TSV} does not list`,
		]);
	});

	test("two lines that name one host file fail", () => {
		const twice = { ...COPY, path: "macos/Sources/B.swift" };
		expect(findings("twice", [COPY, twice], [COPY.host])).toEqual([
			`${COPY.host}: listed 2 times`,
		]);
	});

	test("an inherited copy beside an overlay of the same path fails", () => {
		const overlay = `${OVERLAYS}/${PATH}`;
		expect(findings("both", [COPY], [COPY.host, overlay])).toEqual([
			`${PATH}: present at two paths (${COPY.host} and ${overlay})`,
		]);
	});
});

describe("the build takes the whole host or nothing", () => {
	test("--through accepts all, or no flag", () => {
		expect(throughProblem(undefined)).toBeNull();
		expect(throughProblem("all")).toBeNull();
	});

	test("a project that is not the model's render stops the build", () => {
		const { model } = loadPlan(root);
		expect(projectProblem(read(PBXPROJ), model)).toBeNull();
		expect(projectProblem(`${read(PBXPROJ)}\n`, model)).toContain("is stale");
	});

	test("--through refuses a step number", () => {
		for (const raw of ["0", "67", "1,all", ""])
			expect(throughProblem(raw)).toContain("--through");
	});
});

describe("the list's generator", () => {
	const REV = "a".repeat(40);
	const upstream = new Map([[PATH, "1".repeat(40)]]);

	test("pins each listed file at the revision and keeps the host path", () => {
		const r = refreshManifest([COPY], upstream);
		expect(r.findings).toEqual([]);
		expect(r.entries).toEqual([{ ...COPY, blob: "1".repeat(40) }]);
		const text = renderManifestTsv(REV, r.entries);
		expect(parseManifestTsv(text)).toMatchObject({
			revision: REV,
			entries: r.entries,
		});
	});

	test("a listed file that upstream does not have at the revision fails", () => {
		expect(refreshManifest([COPY], new Map()).findings).toEqual([
			`${PATH}: not in the upstream tree at the revision`,
		]);
	});

	test("--set adds or moves a line, --drop removes one, and a wrong edit throws", () => {
		const other = "macos/Sources/B.swift";
		const set = `${other}=${INHERITED_DIR}/${other}`;
		const added = editEntries([COPY], [set], []);
		expect(added.map((e) => e.path)).toEqual([PATH, other]);
		expect(editEntries(added, [], [other])).toEqual([COPY]);
		expect(() => editEntries([COPY], ["no-host"], [])).toThrow("--set");
		expect(() => editEntries([COPY], [], [other])).toThrow("--drop");
		expect(() => editEntries([COPY], ["yen/none.txt=x"], [])).toThrow("scope");
	});

	test("the command fails without an upstream clone", () => {
		const r = spawnSync(
			"bun",
			[join(root, "scripts/rebuild/34-inherited-manifest.ts"), "--check"],
			{ cwd: root, encoding: "utf8" },
		);
		expect(r.status).not.toBe(0);
		expect(`${r.stdout}${r.stderr}`).toContain("--ghostty-repo");
	});
});
