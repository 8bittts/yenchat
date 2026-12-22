// The tracked host is its own source (`_docs/16-rebuild.md` → Tracked host):
// `53-tracked-host.ts --check` passes with no generated tree, never compares
// an overlay, an inherited copy or a project file with the generated tree,
// and keeps the comparison only for the two engine headers, which the engine
// build writes. A file the 2.000 removals deleted is out of the host, and
// nothing names the retired Dock tile target.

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
import * as trackedHost from "../scripts/rebuild/53-tracked-host";
import { checkFindings } from "../scripts/rebuild/53-tracked-host";
import { gitBlobId } from "../scripts/rebuild/lib/tracked-diff";
import {
	agreementFindings,
	derivationPath,
	type HostFile,
	hostPlan,
	INHERITED_DIR,
	OVERLAYS,
	PBXPROJ,
} from "../scripts/rebuild/lib/tracked-host";

const root = join(import.meta.dir, "..");
const read = (p: string) => readFileSync(join(root, p), "utf8");
const scratch = mkdtempSync(join(tmpdir(), "yen-402-"));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

function put(dir: string, path: string, data: string | Buffer): void {
	mkdirSync(dirname(join(dir, path)), { recursive: true });
	writeFileSync(join(dir, path), data);
}

const UPSTREAM = "let upstream = 1\n";

/** A line of the host list, pinned at `UPSTREAM`. */
const listed = (path: string, host: string) => ({
	path,
	blob: gitBlobId(Buffer.from(UPSTREAM)),
	host,
});

describe("the committed host is its own source", () => {
	test("53 --check passes on the committed tree with no generated tree", () => {
		expect(checkFindings(root, null).findings).toEqual([]);
	});

	test("the command passes without the generated tree and without the opt-out", () => {
		const env = { ...process.env, YEN_ALLOW_MISSING_VENDOR_TREE: "" };
		const script = join(root, "scripts", "rebuild", "53-tracked-host.ts");
		const r = spawnSync("bun", [script, "--check"], {
			cwd: root,
			encoding: "utf8",
			env,
		});
		expect(`${r.status} ${r.stdout}${r.stderr}`).toMatch(
			/^0 [\s\S]*RAN\|tracked-host\|check files=\d+ /,
		);
	}, 60_000);
});

describe("no comparison with the generated tree outside the engine headers", () => {
	test("an inherited copy, a patched copy, an overlay and a project copy that differ from the tree pass", () => {
		const dir = join(scratch, "agree");
		const tree = join(scratch, "agree-tree");
		const plan = hostPlan(dir, [
			listed("macos/A.swift", `${INHERITED_DIR}/macos/A.swift`),
			listed("macos/B.swift", `${OVERLAYS}/macos/B.swift`),
			listed("macos/x.plist", "yen-app/YEN.xcodeproj/x.plist"),
		]).filter((f) => !f.link);
		for (const f of plan) {
			put(dir, f.host, UPSTREAM);
			put(tree, f.path, "// the pipeline generated other text\n");
		}
		expect(agreementFindings({ root: dir, plan, tree })).toEqual([]);
	});

	test("an engine header that differs from the tree's include file still fails", () => {
		const dir = join(scratch, "header");
		const tree = join(scratch, "header-tree");
		const header: HostFile = {
			path: "include/yen.h",
			cls: "engine-header",
			host: "yen-terminal/ghostty/macos/YENKit.xcframework/macos-arm64/Headers/yen.h",
			upstreamBlob: null,
			upstreamPath: null,
			link: null,
			regular: false,
		};
		put(dir, header.host, "int a;\n");
		put(tree, header.path, "int b;\n");
		expect(agreementFindings({ root: dir, plan: [header], tree })).toEqual([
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
	test("the class of an inherited file is read from its copy", () => {
		const dir = join(scratch, "class");
		put(dir, `${INHERITED_DIR}/macos/Same.swift`, UPSTREAM);
		put(dir, `${INHERITED_DIR}/macos/Edited.swift`, "let edited = 2\n");
		const plan = hostPlan(
			dir,
			["macos/Same.swift", "macos/Edited.swift"].map((p) =>
				listed(p, `${INHERITED_DIR}/${p}`),
			),
			[],
		);
		expect(plan.map((f) => `${f.path} ${f.cls}`)).toEqual([
			"macos/Edited.swift inherited-patched",
			"macos/Same.swift inherited",
		]);
		expect(agreementFindings({ root: dir, plan, tree: null })).toEqual([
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
