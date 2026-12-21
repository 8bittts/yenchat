// The tracked host is its own source (`_docs/16-rebuild.md` → Tracked host):
// `53-tracked-host.ts --check` passes with no generated tree, never compares
// an overlay, an inherited copy or a project file with the generated tree,
// and keeps the comparison only for the two engine headers, which the engine
// build writes. A file the 2.000 removals deleted is out of the host, and
// nothing names the retired Dock tile target.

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
import { canonicalJson } from "../scripts/lib/rebuild-data";
import { universeFiles } from "../scripts/rebuild/37-admission-order";
import * as trackedHost from "../scripts/rebuild/53-tracked-host";
import {
	checkFindings,
	DEVIATIONS_FILE,
	loadPlan,
} from "../scripts/rebuild/53-tracked-host";
import { deviations } from "../scripts/rebuild/55-tracked-order";
import { TARGET_ORDER } from "../scripts/rebuild/lib/host-admission";
import { gitBlobId } from "../scripts/rebuild/lib/tracked-diff";
import {
	agreementFindings,
	derivationPath,
	type HostFile,
	hostPlan,
	INHERITED_DIR,
	OVERLAYS,
	PBXPROJ,
	type PlanInputs,
} from "../scripts/rebuild/lib/tracked-host";

const root = join(import.meta.dir, "..");
const read = (p: string) => readFileSync(join(root, p), "utf8");
const scratch = mkdtempSync(join(tmpdir(), "yen-402-"));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

function put(dir: string, path: string, data: string | Buffer): void {
	mkdirSync(dirname(join(dir, path)), { recursive: true });
	writeFileSync(join(dir, path), data);
}

function blobs(dir: string): (path: string) => string | null {
	return (path) =>
		existsSync(join(dir, path))
			? gitBlobId(readFileSync(join(dir, path)))
			: null;
}

const UPSTREAM = "let upstream = 1\n";
const step = { id: "ADM-1", order: 1, tests: [], resources: [] };

/** One admission step over the named paths, with a source row and an inherited row each. */
function inputs(
	dir: string,
	files: { path: string; overlay?: boolean; link?: boolean; use?: string }[],
): PlanInputs {
	return {
		admission: [{ ...step, files: files.map((f) => f.path) }],
		sources: new Map(
			files.map((f) => [
				f.path,
				{
					path: f.path,
					origin: f.overlay ? "yen-owned" : "patched",
					mechanisms: f.overlay ? [`overlay:${f.path}`] : [],
					targets: ["YEN"],
					link: f.link === true,
				},
			]),
		),
		inherited: new Map(
			files
				.filter((f) => !f.overlay && !f.link)
				.map((f) => [
					f.path,
					{
						path: f.path,
						use: f.use ?? "patched",
						upstream_blob: gitBlobId(Buffer.from(UPSTREAM)),
						upstream_path: f.path,
						via: ["step:scripts/lib/overlay-phases/01-branding.sh:49"],
					},
				]),
		),
		retired: [],
		blobAt: blobs(dir),
	};
}

describe("the committed host is its own source", () => {
	test("53 --check passes on the committed tree with no generated tree", () => {
		expect(checkFindings(root, null).findings).toEqual([]);
	});

	test("the command passes without the generated tree and without the opt-out", () => {
		const env = Object.fromEntries(
			Object.entries(process.env).filter(
				([k]) => k !== "YEN_ALLOW_MISSING_VENDOR_TREE",
			),
		);
		const r = spawnSync(
			"bun",
			["scripts/rebuild/53-tracked-host.ts", "--check"],
			{
				cwd: root,
				encoding: "utf8",
				env,
			},
		);
		expect(`${r.status} ${r.stdout}${r.stderr}`).toMatch(
			/^0 [\s\S]*RAN\|tracked-host\|check files=\d+ /,
		);
	}, 60_000);

	test("the deviations file is what the resolver gives for the host's files", () => {
		expect(canonicalJson({ deviations: deviations(root) })).toBe(
			read(DEVIATIONS_FILE),
		);
	});

	test("every planned overlay and inherited file exists, and no class is an alias", () => {
		const loaded = loadPlan(root);
		for (const f of loaded.plan) {
			expect(f.cls as string).not.toBe("alias");
			if (f.cls === "overlay" || f.cls.startsWith("inherited"))
				expect(`${f.path} ${existsSync(join(root, f.host as string))}`).toBe(
					`${f.path} true`,
				);
		}
	});
});

describe("no comparison with the generated tree outside the engine headers", () => {
	test("an inherited copy, a patched copy, an overlay and a project copy that differ from the tree pass", () => {
		const dir = join(scratch, "agree");
		const tree = join(scratch, "agree-tree");
		const cases: HostFile[] = [
			{ cls: "inherited", host: `${INHERITED_DIR}/macos/A.swift` },
			{ cls: "overlay", host: `${OVERLAYS}/macos/B.swift` },
			{ cls: "project-copy", host: "yen-app/YEN.xcodeproj/x.plist" },
		].map((c, i) => ({
			path: ["macos/A.swift", "macos/B.swift", "macos/x.plist"][i] as string,
			cls: c.cls as HostFile["cls"],
			host: c.host,
			targets: ["YEN"],
			order: 1,
			step: "ADM-1",
			upstreamBlob: gitBlobId(Buffer.from(UPSTREAM)),
			upstreamPath: "macos/A.swift",
			via: [],
			link: null,
			regular: false,
		}));
		for (const f of cases) {
			put(dir, f.host as string, UPSTREAM);
			put(tree, f.path, "// the pipeline generated other text\n");
		}
		expect(
			agreementFindings({ root: dir, plan: cases, retired: [], tree }),
		).toEqual([]);
	});

	test("an engine header that differs from the tree's include file still fails", () => {
		const dir = join(scratch, "header");
		const tree = join(scratch, "header-tree");
		const header: HostFile = {
			path: "include/yen.h",
			cls: "engine-header",
			host: "yen-terminal/ghostty/macos/YENKit.xcframework/macos-arm64/Headers/yen.h",
			targets: [],
			order: 1,
			step: "ADM-1",
			upstreamBlob: null,
			upstreamPath: null,
			via: [],
			link: null,
			regular: false,
		};
		put(dir, header.host as string, "int a;\n");
		put(tree, header.path, "int b;\n");
		expect(
			agreementFindings({ root: dir, plan: [header], retired: [], tree }),
		).toEqual([
			`${header.path}: ${header.host} differs from the file the reference pipeline generated`,
		]);
	});

	test("53 exports no tree comparison of settings, Resources phases or aliases", () => {
		const names = Object.keys(trackedHost);
		for (const gone of [
			"ALIASES",
			"aliasFindings",
			"referenceSettings",
			"resourcePhases",
			"resourcePhaseFindings",
		])
			expect(names).not.toContain(gone);
	});
});

describe("the plan holds what the host holds", () => {
	test("an admitted overlay or inherited file with no tracked file is out of the plan", () => {
		const dir = join(scratch, "removed");
		put(dir, `${OVERLAYS}/macos/Kept.swift`, "struct Kept {}\n");
		put(dir, `${INHERITED_DIR}/macos/KeptCopy.swift`, UPSTREAM);
		const plan = hostPlan(
			inputs(dir, [
				{ path: "macos/Kept.swift", overlay: true },
				{ path: "macos/Gone.swift", overlay: true },
				{ path: "macos/KeptCopy.swift" },
				{ path: "macos/GoneCopy.swift" },
			]),
		);
		expect(plan.map((f) => f.path)).toEqual([
			"macos/Kept.swift",
			"macos/KeptCopy.swift",
		]);
	});

	test("a link of the generated tree is out of the plan", () => {
		const dir = join(scratch, "link");
		const plan = hostPlan(
			inputs(dir, [{ path: "macos/Alias.swift", link: true }]),
		);
		expect(plan).toEqual([]);
	});

	test("the class of an inherited file is read from its copy", () => {
		const dir = join(scratch, "class");
		put(dir, `${INHERITED_DIR}/macos/Same.swift`, UPSTREAM);
		put(dir, `${INHERITED_DIR}/macos/Edited.swift`, "let edited = 2\n");
		const plan = hostPlan(
			inputs(dir, [
				{ path: "macos/Same.swift", use: "patched" },
				{ path: "macos/Edited.swift", use: "unchanged" },
			]),
		);
		expect(plan.map((f) => `${f.path} ${f.cls}`)).toEqual([
			"macos/Edited.swift inherited-patched",
			"macos/Same.swift inherited",
		]);
		expect(
			agreementFindings({ root: dir, plan, retired: [], tree: null }),
		).toEqual([
			`macos/Edited.swift: derivation missing at ${derivationPath("macos/Edited.swift")}`,
		]);
	});

	test("a derivation left behind by a removed copy fails the check", () => {
		const dir = join(scratch, "left-behind");
		put(dir, derivationPath("macos/Gone.swift"), "-a\n+b\n");
		expect(trackedHost.staleDerivations(dir, [])).toEqual([
			`${derivationPath("macos/Gone.swift")}: derivation with no patched copy`,
		]);
	});
});

describe("the retired Dock tile target is gone from the host", () => {
	test("the admission targets and the universe name no Dock tile target", () => {
		expect(TARGET_ORDER).not.toContain("DockTilePlugin");
		for (const f of universeFiles(root, false))
			expect(`${f.path} ${f.targets.join(",")}`).not.toContain(
				"DockTilePlugin",
			);
	});

	test("the rendered project and the renderer name no Dock tile file or target", () => {
		expect(read(PBXPROJ)).not.toContain("DockTile");
		expect(read("scripts/rebuild/lib/tracked-project.ts")).not.toContain(
			"DockTilePlugin",
		);
		expect(read("scripts/rebuild/53-tracked-host.ts")).not.toContain(
			"YEN.ConfigTypes.swift",
		);
	});
});
