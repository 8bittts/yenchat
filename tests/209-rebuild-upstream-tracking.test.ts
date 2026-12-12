import { afterAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
	existsSync,
	lstatSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
	canonicalJsonl,
	machinePrivacyContext,
	privacyFindings,
	type Row,
	sha256,
} from "../scripts/lib/rebuild-data";
import { inventoryLabels } from "../scripts/rebuild/34-inherited-manifest";
import {
	admission,
	readText,
	universeFiles,
} from "../scripts/rebuild/37-admission-order";
import { appCommit } from "../scripts/rebuild/60-persisted-state";
import { requireGeneratedPath } from "../scripts/rebuild/lib/generated-tree";
import {
	type AdmFile,
	admissionFindings,
	buildGraph,
	orderFindings,
	stepRow,
	steps,
} from "../scripts/rebuild/lib/host-admission";
import {
	DISPOSITIONS_TSV,
	dispositionFindings,
	parseDispositions,
} from "../scripts/rebuild/lib/host-bump";
import {
	buildManifest,
	type InheritedInputs,
	MANIFEST_TSV,
	PAIR_MANIFEST,
	parseManifestTsv,
	parsePairManifest,
	renderManifestTsv,
	SUMMARY_FILE,
	UIF_SET_FILE,
	type UpstreamFile,
} from "../scripts/rebuild/lib/host-inherited";
import {
	extractActionTags,
	extractCliActions,
	extractConfigKeys,
	extractKeybindActions,
	extractSurface,
	SOURCES,
	SURFACE_DISPOSITIONS,
	SURFACE_RECORD,
	USF_SET_FILE,
} from "../scripts/rebuild/lib/host-surface";
import { makeAuditRoot } from "./fixtures/audit-root";

// The tracked host copies upstream files instead of regenerating them, so an
// inherited file silently ages unless a check compares it with upstream at
// every bump (_docs/todos.md, Phase 3; _docs/16-rebuild.md → Upstream tracking
// for the tracked host). These tests hold the committed manifest, surface list
// and admission order to their generators, and prove that each check fails for
// the reason it states.

const repoRoot = process.cwd();
const temps: string[] = [];
afterAll(() => {
	for (const dir of temps) rmSync(dir, { recursive: true, force: true });
});

function temp(prefix: string): string {
	const dir = mkdtempSync(join(tmpdir(), prefix));
	temps.push(dir);
	return dir;
}

function text(path: string): string {
	return readFileSync(join(repoRoot, path), "utf8");
}

function rows(file: string): Row[] {
	return text(`rebuild/${file}`)
		.split("\n")
		.filter(Boolean)
		.map((line) => JSON.parse(line) as Row);
}

const reference = JSON.parse(text("rebuild/reference.json")) as {
	engine: { commit: string };
};
const pin = reference.engine.commit;

// ---------------------------------------------------------------------------
// Git fixtures: a throwaway repository with a fixed identity and no hooks.
// ---------------------------------------------------------------------------
const GIT_ENV = {
	...process.env,
	GIT_AUTHOR_NAME: "fixture",
	GIT_AUTHOR_EMAIL: "fixture@fixture.invalid",
	GIT_COMMITTER_NAME: "fixture",
	GIT_COMMITTER_EMAIL: "fixture@fixture.invalid",
	GIT_CONFIG_NOSYSTEM: "1",
	GIT_CONFIG_GLOBAL: "/dev/null",
};

function git(repo: string, args: string[]): string {
	const r = spawnSync(
		"git",
		["-c", "core.hooksPath=/dev/null", "-c", "commit.gpgsign=false", ...args],
		{
			cwd: repo,
			env: GIT_ENV,
			encoding: "utf8",
		},
	);
	if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
	return r.stdout.trim();
}

function writeFiles(repo: string, files: Record<string, string>): void {
	for (const [path, body] of Object.entries(files)) {
		mkdirSync(dirname(join(repo, path)), { recursive: true });
		writeFileSync(join(repo, path), body);
	}
}

function commit(repo: string, message: string): string {
	git(repo, ["add", "-A"]);
	git(repo, ["commit", "-q", "-m", message]);
	return git(repo, ["rev-parse", "HEAD"]);
}

function newRepo(prefix: string): string {
	const repo = temp(prefix);
	git(repo, ["init", "-q", "-b", "main"]);
	return repo;
}

function bun(args: string[]): { status: number | null; out: string } {
	const r = spawnSync("bun", args, {
		cwd: repoRoot,
		encoding: "utf8",
		env: process.env,
	});
	return { status: r.status, out: `${r.stdout}${r.stderr}` };
}

function lines(n: number, word: string): string {
	return Array.from(
		{ length: n },
		(_, i) => `let ${word}${i} = ${i} // ${word} line ${i}`,
	).join("\n");
}

// ---------------------------------------------------------------------------
describe("inherited-file manifest (34)", () => {
	const set = rows(UIF_SET_FILE);
	const summary = JSON.parse(text(SUMMARY_FILE)) as Record<string, unknown>;

	test("the set, the TSV and the summary agree and name the engine pin", () => {
		expect(set.length).toBeGreaterThan(300);
		expect(sha256(canonicalJsonl(set))).toBe(summary.set_sha256 as string);
		expect(text(MANIFEST_TSV)).toBe(renderManifestTsv(pin, set));
		expect(sha256(text(MANIFEST_TSV))).toBe(summary.tsv_sha256 as string);
		expect(summary.revision).toBe(pin);
		const parsed = parseManifestTsv(text(MANIFEST_TSV));
		expect(parsed.revision).toBe(pin);
		expect(parsed.entries.length).toBe(set.length);
		for (const row of set) {
			expect(row.revision).toBe(pin);
			expect(
				row.label === "keep" ||
					row.label === "replace" ||
					row.label === "retire",
			).toBe(true);
			expect(String(row.upstream_blob)).toMatch(/^[0-9a-f]{40}$/);
		}
	});

	test("the committed inputs derive the committed rows with no finding", () => {
		const upstream = new Map<string, UpstreamFile>(
			set.map((r) => [
				String(r.upstream_path),
				{ blob: String(r.upstream_blob), sha256: String(r.upstream_sha256) },
			]),
		);
		const own = new Map(
			set
				.filter((r) => r.license !== "MIT")
				.map((r) => [String(r.upstream_path), String(r.license)]),
		);
		const result = buildManifest({
			pin,
			upstream,
			sources: rows("rows/source-files.jsonl"),
			bundle: rows("rows/bundle-paths.jsonl"),
			pairs: parsePairManifest(text(PAIR_MANIFEST)),
			labels: inventoryLabels(repoRoot),
			ownLicense: own,
			license: "MIT",
		});
		expect(result.findings).toEqual([]);
		expect(canonicalJsonl(result.rows)).toBe(canonicalJsonl(set));
	});

	test("an unchanged row matches the generated tree byte for byte", () => {
		const mirror = join(repoRoot, "yen-terminal/ghostty");
		if (
			!requireGeneratedPath(
				mirror,
				"the inherited-file mirror check",
				"run apply-overlays.sh",
			)
		)
			return;
		const unchanged = set.filter(
			(row) =>
				row.use === "unchanged" && !String(row.path).startsWith("Contents/"),
		);
		expect(unchanged.length).toBeGreaterThan(100);
		// A row the generated tree cannot back with a regular file is wrong.
		const isRegular = (file: string) =>
			existsSync(file) && !lstatSync(file).isSymbolicLink();
		expect(isRegular(join(mirror, "no-such-file"))).toBe(false);
		for (const row of unchanged) {
			const file = join(mirror, String(row.path));
			expect(`${row.path} regular=${isRegular(file)}`).toBe(
				`${row.path} regular=true`,
			);
			expect(`${row.path} ${sha256(readFileSync(file))}`).toBe(
				`${row.path} ${row.upstream_sha256}`,
			);
		}
	});
});

// A one-file fixture for the manifest's cross-checks.
function manifestFixture(): InheritedInputs {
	const upstream = new Map<string, UpstreamFile>([
		["macos/Sources/A.swift", { blob: "a".repeat(40), sha256: "1".repeat(64) }],
		["macos/Sources/B.xib", { blob: "b".repeat(40), sha256: "2".repeat(64) }],
		[
			"src/shell-integration/bash/x.sh",
			{ blob: "c".repeat(40), sha256: "3".repeat(64) },
		],
	]);
	const src = (id: string, path: string, extra: Partial<Row>): Row => ({
		id,
		root: "mirror",
		origin: "patched",
		path,
		upstream_path: path,
		upstream_sha256: upstream.get(path)?.sha256,
		units: ["xcode:YEN:swift"],
		mechanisms: ["step:scripts/lib/overlay-phases/01-branding.sh:49"],
		...extra,
	});
	return {
		pin: "f".repeat(40),
		upstream,
		sources: [
			src("SRC-a", "macos/Sources/A.swift", {
				mechanisms: ["overlay:macos/Sources/A.swift"],
			}),
			src("SRC-b", "macos/Sources/B.xib", { units: ["xcode:YEN:xib"] }),
		],
		bundle: [
			{
				id: "BND-x",
				type: "file",
				path: "Contents/Resources/yen/shell-integration/bash/x.sh",
				sha256: "3".repeat(64),
				producer: "xcode:YEN:CpResource",
				origin: "inherited",
			},
			{
				id: "BND-b",
				type: "file",
				path: "Contents/Resources/B.nib",
				origin: "patched",
				origin_basis: "source macos/Sources/B.xib",
			},
		],
		pairs: [
			{
				overlay: "macos/Sources/A.swift",
				sha256: "1".repeat(64),
				upstream: "macos/Sources/A.swift",
			},
		],
		labels: new Map([
			["source-files:SRC-a", { group: "INV-a", disposition: "keep" }],
			["source-files:SRC-b", { group: "INV-b", disposition: "keep" }],
			["bundle-paths:BND-x", { group: "INV-x", disposition: "keep" }],
		]),
		ownLicense: new Map(),
		license: "MIT",
	};
}

describe("inherited-file manifest negative controls", () => {
	const problems = (inputs: InheritedInputs) =>
		buildManifest(inputs).findings.map((f) => `${f.where}: ${f.problem}`);

	test("the fixture itself passes, with one row per used file", () => {
		const result = buildManifest(manifestFixture());
		expect(result.findings).toEqual([]);
		expect(
			result.rows.map((r) => `${r.upstream_path} ${r.use}`).sort(),
		).toEqual([
			"macos/Sources/A.swift replaced",
			"macos/Sources/B.xib patched",
			"src/shell-integration/bash/x.sh unchanged",
		]);
	});

	test("a used file missing from upstream at the pin fails", () => {
		const f = manifestFixture();
		f.upstream.delete("macos/Sources/B.xib");
		expect(problems(f).join("\n")).toContain(
			"macos/Sources/B.xib: the app uses this upstream file but it is not in the upstream tree",
		);
	});

	test("a source-inventory digest that disagrees with the clone fails", () => {
		const f = manifestFixture();
		(f.sources[1] as Row).upstream_sha256 = "9".repeat(64);
		expect(problems(f).join("\n")).toContain("records upstream SHA-256");
	});

	test("an overlay that replaces an upstream file without a pair row fails", () => {
		const f = manifestFixture();
		f.pairs = [];
		expect(problems(f).join("\n")).toContain(
			"an overlay replaces this upstream file but the pair manifest has no row",
		);
	});

	test("a pair row pinned to another upstream digest fails", () => {
		const f = manifestFixture();
		f.pairs = [
			{
				overlay: "macos/Sources/A.swift",
				sha256: "8".repeat(64),
				upstream: "macos/Sources/A.swift",
			},
		];
		expect(problems(f).join("\n")).toContain("the pair manifest pins");
	});

	test("a bundle file built from a source neither manifest covers fails", () => {
		const f = manifestFixture();
		f.bundle.push({
			id: "BND-z",
			type: "file",
			path: "Contents/Resources/Z.nib",
			origin: "patched",
			origin_basis: "source macos/Sources/Z.xib",
		});
		expect(problems(f).join("\n")).toContain(
			"Contents/Resources/Z.nib: the bundle ships this from macos/Sources/Z.xib",
		);
	});

	test("a shipped shell-integration file with no row fails", () => {
		const f = manifestFixture();
		f.bundle.push({
			id: "BND-y",
			type: "file",
			path: "Contents/Resources/yen/shell-integration/bash/y.sh",
			producer: "xcode:YEN:CpResource",
			origin: "patched",
		});
		expect(problems(f).join("\n")).toContain(
			"bash/y.sh: the bundle ships this shell integration file",
		);
	});

	test("a file no inventory group labels fails", () => {
		const f = manifestFixture();
		f.labels.delete("source-files:SRC-b");
		expect(problems(f).join("\n")).toContain(
			"no inventory group labels this file",
		);
	});
});

// ---------------------------------------------------------------------------
describe("inherited-file bump check (35)", () => {
	const repo = newRepo("yen-209-bump-");
	writeFiles(repo, {
		"macos/a.swift": lines(20, "a"),
		"macos/b.swift": lines(20, "b"),
		"macos/c.swift": lines(20, "c"),
		"macos/sub/d.swift": lines(20, "d"),
		"macos/r.swift": lines(20, "r"),
		"src/other.zig": lines(5, "z"),
	});
	const from = commit(repo, "from");
	const blob = (rev: string, path: string) =>
		git(repo, ["rev-parse", `${rev}:${path}`]);
	const manifest = join(repo, "manifest.tsv");
	const entries = [
		"macos/a.swift",
		"macos/b.swift",
		"macos/c.swift",
		"macos/sub/d.swift",
	].map((p) => `${p}\t${blob(from, p)}\tunchanged\tkeep`);
	writeFileSync(
		manifest,
		[
			`# revision=${from}`,
			"# scope=macos/",
			...entries,
			`macos/r.swift\t${blob(from, "macos/r.swift")}\tunchanged\tretire`,
			"",
		].join("\n"),
	);
	writeFiles(repo, {
		"macos/a.swift": `${lines(20, "a")}\nlet changed = true`,
		"macos/sub/new.swift": lines(3, "n"),
		"macos/r.swift": `${lines(20, "r")}\nlet changed = true`,
		"src/other.zig": lines(6, "z"),
	});
	git(repo, ["mv", "macos/b.swift", "macos/b2.swift"]);
	git(repo, ["rm", "-q", "macos/c.swift"]);
	const to = commit(repo, "to");
	const disp = (name: string, body: string[]) => {
		const path = join(repo, `${name}.tsv`);
		writeFileSync(path, ["# fixture", ...body, ""].join("\n"));
		return path;
	};
	const complete = [
		`changed\tmacos/a.swift\t${blob(to, "macos/a.swift")}\ttake\tmaintainer\tupstream fix`,
		`renamed\tmacos/b2.swift\t${blob(to, "macos/b2.swift")}\tadapt\tmaintainer\tfollow the move`,
		`removed\tmacos/c.swift\t-\tskip\toperator\tYEN keeps its own copy`,
		`added\tmacos/sub/new.swift\t${blob(to, "macos/sub/new.swift")}\ttake\tmaintainer\tnew helper`,
	];
	const run = (dispositions: string, extra: string[] = []) =>
		bun([
			"scripts/rebuild/35-inherited-bump.ts",
			"--ghostty-repo",
			repo,
			"--to",
			to,
			"--manifest",
			manifest,
			"--dispositions",
			dispositions,
			...extra,
		]);

	test("with no dispositions it fails on the change, the rename, the removal and the new file only", () => {
		const r = run(disp("none", []));
		expect(r.status).toBe(1);
		expect(r.out).toContain(
			`FAIL|changed macos/a.swift blob ${blob(to, "macos/a.swift")}: no disposition`,
		);
		expect(r.out).toContain("FAIL|renamed macos/b2.swift (from macos/b.swift)");
		expect(r.out).toContain(
			"FAIL|removed macos/c.swift blob -: no disposition",
		);
		expect(r.out).toContain("FAIL|added macos/sub/new.swift");
		expect(r.out).toContain(
			"changed=1 renamed=1 removed=1 added=1 retired=1 findings=4",
		);
		// A file outside the scope and a retired file need nothing.
		expect(r.out).not.toContain("src/other.zig");
		expect(r.out).not.toContain("r.swift");
	});

	test("with a disposition for each change it passes and prints the receipt", () => {
		const r = run(disp("complete", complete));
		expect(r.status).toBe(0);
		expect(r.out).toContain(
			`RAN|upstream-inherited-bump|from=${from.slice(0, 12)} to=${to.slice(0, 12)} changed=1 renamed=1 removed=1 added=1 retired=1 disposed=4 findings=0`,
		);
	});

	test("a disposition recorded for an older blob of the same file is stale", () => {
		const stale = complete.map((l) =>
			l.startsWith("changed")
				? `changed\tmacos/a.swift\t${blob(from, "macos/a.swift")}\ttake\tmaintainer\tolder decision`
				: l,
		);
		const r = run(disp("stale", stale));
		expect(r.status).toBe(1);
		expect(r.out).toContain(
			`a disposition exists for blob ${blob(from, "macos/a.swift")}, which is stale`,
		);
	});

	test("a skip decided by the maintainer alone, or with no reason, fails", () => {
		const bad = complete.map((l) =>
			l.startsWith("removed")
				? "removed\tmacos/c.swift\t-\tskip\tmaintainer\t"
				: l,
		);
		const r = run(disp("skip", bad));
		expect(r.status).toBe(1);
		expect(r.out).toContain("a skip is the operator's decision");
		expect(r.out).toContain("a skip needs a reason");
	});

	test("a manifest that is not at the from revision fails before any diff", () => {
		const r = run(disp("from", complete), ["--from", to]);
		expect(r.status).toBe(1);
		expect(r.out).toContain("FAIL|from|the manifest is at");
	});

	test("a manifest blob the from revision does not have fails", () => {
		const wrong = join(repo, "wrong.tsv");
		writeFileSync(
			wrong,
			readFileSync(manifest, "utf8").replace(
				blob(from, "macos/a.swift"),
				"0".repeat(40),
			),
		);
		const r = bun([
			"scripts/rebuild/35-inherited-bump.ts",
			"--ghostty-repo",
			repo,
			"--to",
			to,
			"--manifest",
			wrong,
			"--dispositions",
			disp("w", complete),
		]);
		expect(r.status).toBe(1);
		expect(r.out).toContain(
			`macos/a.swift: the manifest pins blob ${"0".repeat(40)}`,
		);
	});

	test("the committed proof run and dispositions file are consistent", () => {
		const proof = JSON.parse(
			text("rebuild/host/inherited-bump-proof.json"),
		) as {
			from: string;
			to: string;
			changes: { kind: string; path: string; blob: string }[];
			counts: Record<string, number>;
			undisposed: number;
		};
		expect(proof.from).toBe(pin);
		expect(proof.to).not.toBe(pin);
		const sum = Object.values(proof.counts).reduce((a, b) => a + b, 0);
		expect(sum).toBe(proof.changes.length);
		expect(proof.changes.length).toBeGreaterThan(0);
		const committed = parseDispositions(text(DISPOSITIONS_TSV));
		// Each committed disposition is well formed; the proof's changes are undecided until a real bump decides them.
		expect(dispositionFindings([], committed)).toEqual([]);
		expect(proof.undisposed).toBe(
			dispositionFindings(proof.changes as never, committed).length,
		);
	});
});

// ---------------------------------------------------------------------------
const CONFIG = (extra = "") => `/// Config is the main config struct.
const std = @import("std");

const Config = @This();

/// The font family.
@"font-family": RepeatableString = .{},

/// The font size.
@"font-size": f32 = switch (builtin.target.os.tag) {
    // On macOS bigger.
    .macos => 13,
    else => 12,
},
${extra}
term: []const u8 = "xterm-ghostty",

_arena: ?ArenaAllocator = null,
${Array.from({ length: 50 }, (_, i) => `@"filler-${i}": bool = false,`).join("\n")}

pub fn load() void {}
`;
const BINDING = `pub const Action = union(enum) {
    ignore,
    csi: []const u8,
${Array.from({ length: 20 }, (_, i) => `    action_${i},`).join("\n")}

    pub const Key = @typeInfo(Action).@"union".tag_type.?;
};
`;
const HEADER = `typedef enum {
${Array.from({ length: 10 }, (_, i) => `  GHOSTTY_ACTION_T${i},`).join("\n")}
  GHOSTTY_ACTION_QUIT,
} ghostty_action_tag_e;

${Array.from({ length: 10 }, (_, i) => `GHOSTTY_API void ghostty_app_f${i}(void);`).join("\n")}
`;
const CLI = `pub const Action = enum {
    version,
    help,
    @"list-fonts",
    @"show-config",
    boo,

    pub fn detectSpecialCase() void {}
};
`;
const VT = `#include <ghostty/vt/a.h>
${Array.from({ length: 10 }, (_, i) => `GHOSTTY_API int ghostty_vt_f${i}(int a,\n    int b);`).join("\n")}
`;
const surfaceFiles = (config = CONFIG()) =>
	new Map<string, string>([
		[SOURCES.config, config],
		[SOURCES.binding, BINDING],
		[SOURCES.header, HEADER],
		[SOURCES.cli, CLI],
		[`${SOURCES.vt}.h`, VT],
	]);

describe("upstream surface list (36)", () => {
	test("each extractor reads its fixture, defaults included", () => {
		const items = extractSurface(surfaceFiles());
		const config = items.filter((i) => i.kind === "config-key");
		expect(config.find((i) => i.name === "font-size")?.value).toBe(
			"f32 = switch (builtin.target.os.tag) { .macos => 13, else => 12, }",
		);
		expect(config.find((i) => i.name === "term")?.value).toBe(
			'[]const u8 = "xterm-ghostty"',
		);
		expect(config.some((i) => i.name.startsWith("_"))).toBe(false);
		expect(items.find((i) => i.name === "csi")?.value).toBe("[]const u8");
		expect(items.filter((i) => i.kind === "action-tag").length).toBe(11);
		expect(
			items.filter((i) => i.kind === "cli-action").map((i) => i.name),
		).toEqual(["version", "help", "list-fonts", "show-config", "boo"]);
		expect(items.filter((i) => i.kind === "vt-function").length).toBe(10);
		expect(items.filter((i) => i.kind === "app-function").length).toBe(10);
	});

	test("each extractor fails closed when its anchor is gone", () => {
		expect(() =>
			extractConfigKeys(
				CONFIG().replace("const Config = @This();", "const Cfg = @This();"),
			),
		).toThrow("anchor 'const Config = @This();' not found");
		expect(() =>
			extractConfigKeys(
				CONFIG()
					.replace(/^@"filler-.*$/gm, "")
					.replace(/^@"font-/gm, '    @"font-'),
			),
		).toThrow("the declaration form changed");
		expect(() =>
			extractKeybindActions(BINDING.replace("union(enum)", "union(Tag)")),
		).toThrow("anchor not found");
		expect(() =>
			extractActionTags(
				HEADER.replace("ghostty_action_tag_e", "ghostty_action_e"),
			),
		).toThrow("anchor 'ghostty_action_tag_e' not found");
		expect(() =>
			extractCliActions(
				CLI.replace("pub const Action = enum {", "pub const Command = enum {"),
			),
		).toThrow("anchor not found");
		const noApi = surfaceFiles();
		noApi.set(
			SOURCES.header,
			HEADER.replace(/GHOSTTY_API /g, "GHOSTTY_EXPORT "),
		);
		expect(() => extractSurface(noApi)).toThrow("GHOSTTY_API functions");
		const noVt = surfaceFiles();
		noVt.set(`${SOURCES.vt}.h`, "#pragma once\n");
		expect(() => extractSurface(noVt)).toThrow(
			`${SOURCES.vt}: only 0 GHOSTTY_API functions`,
		);
		const moved = surfaceFiles();
		moved.delete(SOURCES.cli);
		expect(() => extractSurface(moved)).toThrow(
			`${SOURCES.cli}: missing at this revision`,
		);
	});

	test("a bump that adds one config key fails for that key and passes with its disposition", () => {
		const repo = newRepo("yen-209-surface-");
		const write = (config: string) =>
			writeFiles(repo, {
				[SOURCES.config]: config,
				[SOURCES.binding]: BINDING,
				[SOURCES.header]: HEADER,
				[SOURCES.cli]: CLI,
				[`${SOURCES.vt}.h`]: VT,
			});
		write(CONFIG());
		const from = commit(repo, "from");
		write(CONFIG('/// A new key.\n@"one-added-key": bool = true,\n'));
		const to = commit(repo, "to");
		const disp = join(repo, "surface.tsv");
		const gate = () =>
			bun([
				"scripts/rebuild/36-upstream-surface.ts",
				"--ghostty-repo",
				repo,
				"--from",
				from,
				"--to",
				to,
				"--dispositions",
				disp,
			]);

		writeFileSync(disp, "# none\n");
		const fail = gate();
		expect(fail.status).toBe(1);
		expect(fail.out).toContain("ADDED|config-key|one-added-key|bool = true");
		expect(fail.out).toContain(
			"FAIL|added config-key one-added-key: no disposition",
		);
		expect(fail.out).toContain("added=1 removed=0 changed=0 findings=1");

		writeFileSync(
			disp,
			"config-key\tone-added-key\tmaybe\tno decision recorded\n",
		);
		expect(gate().out).toContain(
			"decision maybe is not one of adopt, opt-out, not-applicable, pending",
		);

		writeFileSync(
			disp,
			"config-key\tone-added-key\tadopt\tthe tracked host ports it\n",
		);
		const pass = gate();
		expect(pass.status).toBe(0);
		expect(pass.out).toContain(
			`RAN|upstream-surface-bump|from=${from.slice(0, 12)} to=${to.slice(0, 12)} added=1 removed=0 changed=0 disposed=1 findings=0`,
		);
	});

	test("the committed list matches its record and the source inventory's upstream digests", () => {
		const set = rows(USF_SET_FILE);
		const record = JSON.parse(text(SURFACE_RECORD)) as {
			revision: string;
			set_sha256: string;
			counts: Record<string, number>;
			sources: Record<string, { sha256: string }>;
			comparisons: Record<string, { both: number }>;
		};
		expect(record.revision).toBe(pin);
		expect(sha256(canonicalJsonl(set))).toBe(record.set_sha256);
		const counts: Record<string, number> = {};
		for (const r of set)
			counts[String(r.kind)] = (counts[String(r.kind)] ?? 0) + 1;
		expect(counts).toEqual(record.counts);
		// Each surface source the reference build read has the same upstream digest in the source inventory.
		const upstreamDigest = new Map(
			rows("rows/source-files.jsonl")
				.filter((r) => typeof r.upstream_path === "string")
				.map((r) => [String(r.upstream_path), String(r.upstream_sha256)]),
		);
		let matched = 0;
		for (const [path, source] of Object.entries(record.sources)) {
			const known = upstreamDigest.get(path);
			if (known === undefined) continue;
			expect(`${path} ${source.sha256}`).toBe(`${path} ${known}`);
			matched++;
		}
		expect(matched).toBeGreaterThanOrEqual(4);
		expect(Object.keys(record.comparisons).length).toBe(9);
		expect(
			parseSurfaceLines(text(SURFACE_DISPOSITIONS)),
		).toBeGreaterThanOrEqual(0);
	});
});

function parseSurfaceLines(body: string): number {
	return body.split("\n").filter((l) => l.trim() && !l.startsWith("#")).length;
}

// ---------------------------------------------------------------------------
describe("audit receipts for the tracked host (verify-audit-layers.sh)", () => {
	// A Ghostty audit runs after a bump, when the baseline pin is ahead of the
	// revision the manifest pins. The checkout has no bump in progress, so the
	// passing case needs a stand-in root that states both revisions.
	const bumped = makeAuditRoot(repoRoot, { binaryVendors: ["yazi"] });
	temps.push(bumped.root);
	const { pin12, tracked12 } = bumped;
	const dir = temp("yen-209-audit-");
	const layers = [1, 2, 3, 5, 6].map(
		(n) => `LAYER ${n}: recorded finding for layer ${n}`,
	);
	const layer4 =
		"LAYER 4: reviewed; baseline: added=1 inherited=1 adopted=0 pending=0 opted-out=0 not-applicable=0 asked=0 vt=1.0.2";
	const files = `RAN|upstream-inherited-bump|from=${tracked12} to=${pin12} changed=2 renamed=0 removed=1 added=1 retired=0 disposed=4 findings=0`;
	const surface = `RAN|upstream-surface-bump|from=${tracked12} to=${pin12} added=2 removed=1 changed=3 disposed=2 findings=0`;
	const auditIn = (script: string, name: string, extra: string[]) => {
		const path = join(dir, `${name}.log`);
		writeFileSync(path, [...layers, layer4, ...extra, ""].join("\n"));
		return spawnSync("bash", [script, "ghostty", path], { encoding: "utf8" });
	};
	const audit = (name: string, extra: string[]) =>
		auditIn(bumped.script, name, extra);

	test("both receipts from the tracked revision to the baseline pin pass", () => {
		const r = audit("ok", [files, surface]);
		expect(r.status).toBe(0);
		expect(r.stdout).toContain(
			`upstream-inherited-bump receipt: 4 changes disposed, ${tracked12}..${pin12}`,
		);
		expect(r.stdout).toContain(
			`upstream-surface-bump receipt: 2 changes disposed, ${tracked12}..${pin12}`,
		);
	});

	// A check run from a later revision than the manifest pins reports fewer
	// changes than the host has to absorb, so its receipt must not count.
	test("a receipt that starts at another revision than the manifest pins fails", () => {
		for (const [name, extra, reason] of [
			[
				"files-narrowed",
				[files.replace(`from=${tracked12}`, "from=cccccccccccc"), surface],
				`upstream-inherited-bump receipt starts at from=cccccccccccc, not the tracked revision ${tracked12}`,
			],
			[
				"surface-narrowed",
				[files, surface.replace(`from=${tracked12}`, "from=cccccccccccc")],
				`upstream-surface-bump receipt starts at from=cccccccccccc, not the tracked revision ${tracked12}`,
			],
			[
				"no-from",
				[files.replace(`from=${tracked12} `, ""), surface],
				"upstream-inherited-bump receipt starts at from=none",
			],
		] as const) {
			const r = audit(name, [...extra]);
			expect(r.status).not.toBe(0);
			expect(r.stdout).toContain(reason);
		}
	});

	test("a root whose manifest is missing or names no revision fails", () => {
		for (const tracked of [null, ""] as const) {
			const bare = makeAuditRoot(repoRoot, { tracked });
			temps.push(bare.root);
			const r = auditIn(
				bare.script,
				`bare-${tracked === null ? "none" : "empty"}`,
				[files, surface],
			);
			expect(r.status).not.toBe(0);
			expect(r.stdout).toContain(
				"names no '# revision=', so the tracked revision is unknown",
			);
		}
	});

	test("the checkout itself fails a Ghostty audit, because no bump is in progress", () => {
		const here = text("yen-terminal/.ghostty-baseline").match(
			/^upstream_commit=([0-9a-f]{12})/m,
		)?.[1] as string;
		// The manifest pins the reference engine pin, which is the baseline pin
		// until a vendor bump moves the baseline.
		expect(here).toBe(pin.slice(0, 12));
		const r = auditIn(
			join(
				repoRoot,
				".agents/skills/update-yen/scripts/verify-audit-layers.sh",
			),
			"no-bump",
			[
				files
					.replace(`from=${tracked12}`, `from=${here}`)
					.replace(`to=${pin12}`, `to=${here}`),
				surface
					.replace(`from=${tracked12}`, `from=${here}`)
					.replace(`to=${pin12}`, `to=${here}`),
			],
		);
		expect(r.status).not.toBe(0);
		expect(r.stdout).toContain(
			"upstream-inherited-bump receipt has no earlier from= revision",
		);
	});

	for (const [name, extra, reason] of [
		["no-files", [surface], "no RAN|upstream-inherited-bump| receipt"],
		["no-surface", [files], "no RAN|upstream-surface-bump| receipt"],
		[
			"other-pin",
			[files.replace(`to=${pin12}`, "to=abcdefabcdef"), surface],
			"receipt is for to=abcdefabcdef, not the baseline pin",
		],
		[
			"undisposed",
			[files.replace("disposed=4", "disposed=3"), surface],
			"upstream-inherited-bump receipt: 4 changes but 3 dispositions",
		],
		[
			"surface-undisposed",
			[files, surface.replace("disposed=2", "disposed=1")],
			"upstream-surface-bump receipt: 2 changes but 1 dispositions",
		],
		[
			"findings",
			[files.replace("findings=0", "findings=2"), surface],
			"upstream-inherited-bump receipt does not end with findings=0",
		],
		[
			"missing-field",
			[files.replace(" renamed=0", ""), surface],
			"upstream-inherited-bump receipt is missing renamed=",
		],
	] as const) {
		test(`a Ghostty audit fails: ${name}`, () => {
			const r = audit(name, [...extra]);
			expect(r.status).not.toBe(0);
			expect(r.stdout).toContain(reason);
		});
	}

	test("a binary vendor needs no tracked-host receipt", () => {
		const path = join(dir, "binary.log");
		writeFileSync(
			path,
			[3, 4, 5, 6]
				.map((n) => `LAYER ${n}: recorded finding for layer ${n}`)
				.join("\n"),
		);
		const r = spawnSync("bash", [bumped.script, "yazi", path], {
			encoding: "utf8",
		});
		expect(r.status).toBe(0);
		expect(r.stdout).not.toContain("upstream-inherited-bump");
	});
});

// ---------------------------------------------------------------------------
function admFile(
	path: string,
	targets: string[],
	text: string | null,
	extra: Partial<AdmFile> = {},
): AdmFile {
	return {
		path,
		kind: path.slice(path.lastIndexOf(".") + 1),
		targets,
		label: "keep",
		group: "INV-g",
		acceptance: [],
		text,
		...extra,
	};
}

describe("admission order (37)", () => {
	const set = rows("rows/host-admission.jsonl");
	const record = JSON.parse(text("rebuild/host/admission.json")) as Record<
		string,
		unknown
	>;

	test("the committed steps match their record and cover the universe exactly once", () => {
		expect(sha256(canonicalJsonl(set))).toBe(record.set_sha256 as string);
		expect(set.length).toBe(record.steps as number);
		const universe = universeFiles(repoRoot, false);
		expect(universe.length).toBe(record.universe as number);
		expect(admissionFindings(universe, set)).toEqual([]);
		const orders = set.map((r) => Number(r.order)).sort((a, b) => a - b);
		expect(orders).toEqual(Array.from({ length: set.length }, (_, i) => i + 1));
	});

	test("regenerating from the generated tree reproduces the committed steps", () => {
		if (
			!requireGeneratedPath(
				join(repoRoot, "yen-terminal/ghostty/macos"),
				"the admission-order regeneration",
				"run apply-overlays.sh",
			)
		)
			return;
		const again = admission(repoRoot);
		expect(again.findings).toEqual([]);
		expect(
			canonicalJsonl(
				[...again.rows].sort((a, b) =>
					String(a.id).localeCompare(String(b.id)),
				),
			),
		).toBe(canonicalJsonl(set));
	});

	test("a generated-tree file a later shipping change moved on is read at the reference commit", () => {
		// The generated tree follows the overlays, so a shipping fix after the
		// reference changes its copy; the order is computed from the bytes the
		// reference compiled, which the overlay file at the app commit holds.
		const path =
			"macos/Sources/Features/GitDrawer/GitDrawerSnapshotService.swift";
		const row = rows("rows/source-files.jsonl").find((r) => r.path === path);
		if (!row) throw new Error("the source inventory lost the file");
		const dir = mkdtempSync(join(tmpdir(), "yen-209-moved-"));
		try {
			const file = join(dir, "yen-terminal/ghostty", path);
			mkdirSync(dirname(file), { recursive: true });
			writeFileSync(file, "// a later shipping change\n");
			const commit = appCommit(repoRoot);
			const read = readText(dir, row, commit);
			expect(sha256(read ?? "")).toBe(String(row.sha256));
			// The digest decides: a row with another digest still fails.
			expect(() =>
				readText(dir, { ...row, sha256: sha256("other bytes") }, commit),
			).toThrow(/differs from the source inventory/);
			// A file absent from the tree is not replaced.
			rmSync(file);
			expect(readText(dir, row, commit)).toBeNull();
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	test("a dependency orders a file before its user, a cycle shares a step and a test rides with its code", () => {
		const files = [
			admFile("macos/A.swift", ["YEN"], "struct Alpha { let b: Beta }"),
			admFile("macos/B.swift", ["YEN"], "struct Beta {}"),
			admFile("macos/C.swift", ["YEN"], "class Gamma { var d: Delta? }", {
				group: "INV-c",
			}),
			admFile("macos/D.swift", ["YEN"], "class Delta { var c: Gamma? }", {
				group: "INV-d",
			}),
			admFile("macos/W.xib", ["YEN"], '<customObject customClass="Gamma"/>'),
			admFile(
				"macos/Tests/ATests.swift",
				["YENTests"],
				"@testable import YEN\nstruct ATests { let a = Alpha(b: Beta()) }",
			),
		];
		const graph = buildGraph(files);
		const plan = steps(files, graph);
		const seen = new Set<string>();
		const built = plan.steps.map((s, i) =>
			stepRow(s, i + 1, [], "_docs/16-rebuild.md"),
		);
		const stepOf = (path: string) =>
			built.find((r) =>
				[
					...(r.files as string[]),
					...(r.tests as string[]),
					...(r.resources as string[]),
				].includes(path),
			)?.order as number;
		expect(stepOf("macos/B.swift")).toBeLessThan(stepOf("macos/A.swift"));
		expect(stepOf("macos/C.swift")).toBe(stepOf("macos/D.swift"));
		expect(stepOf("macos/W.xib")).toBeGreaterThan(stepOf("macos/C.swift"));
		expect(stepOf("macos/Tests/ATests.swift")).toBe(stepOf("macos/A.swift"));
		expect(plan.cycles).toEqual([["macos/C.swift", "macos/D.swift"]]);
		expect(orderFindings(built, graph)).toEqual([]);
		expect(seen.size).toBe(0);
	});

	test("a file in no step, in two steps, or retired but admitted fails, and so does a dependency placed later", () => {
		const a = admFile("macos/A.swift", ["YEN"], "struct Alpha { let b: Beta }");
		const b = admFile("macos/B.swift", ["YEN"], "struct Beta {}");
		const r = admFile("macos/R.swift", ["YEN"], "struct Retired {}", {
			label: "retire",
		});
		const step = (order: number, files: string[]) => ({
			order,
			files,
			tests: [],
			resources: [],
		});
		expect(
			admissionFindings([a, b, r], [step(1, ["macos/B.swift"])]),
		).toContain("macos/A.swift: in no step");
		expect(
			admissionFindings(
				[a, b, r],
				[
					step(1, ["macos/B.swift", "macos/A.swift"]),
					step(2, ["macos/A.swift"]),
				],
			),
		).toContain("macos/A.swift: in 2 steps");
		expect(
			admissionFindings(
				[a, b, r],
				[step(1, ["macos/B.swift", "macos/A.swift", "macos/R.swift"])],
			),
		).toContain("macos/R.swift: labeled retire but admitted in a step");
		expect(
			admissionFindings(
				[a, b],
				[step(1, ["macos/B.swift", "macos/A.swift", "macos/X.swift"])],
			),
		).toContain("macos/X.swift: admitted but not in the source inventory");
		const graph = buildGraph([a, b]);
		expect(
			orderFindings(
				[step(1, ["macos/A.swift"]), step(2, ["macos/B.swift"])],
				graph,
			),
		).toEqual(["macos/A.swift (step 1) depends on macos/B.swift (step 2)"]);
	});
});

// ---------------------------------------------------------------------------
describe("privacy of the committed upstream-tracking files", () => {
	test("no committed file holds a home path, a machine name or an email address", () => {
		const files = [
			`rebuild/${UIF_SET_FILE}`,
			MANIFEST_TSV,
			SUMMARY_FILE,
			DISPOSITIONS_TSV,
			"rebuild/host/inherited-bump-proof.json",
			`rebuild/${USF_SET_FILE}`,
			SURFACE_RECORD,
			SURFACE_DISPOSITIONS,
			"rebuild/rows/host-admission.jsonl",
			"rebuild/host/admission.json",
		];
		const context = machinePrivacyContext();
		for (const file of files) {
			expect(
				`${file}: ${privacyFindings(text(file), file, context)
					.map((f) => f.problem)
					.join(", ")}`,
			).toBe(`${file}: `);
		}
	});
});
