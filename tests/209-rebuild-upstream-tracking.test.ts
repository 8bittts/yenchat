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
import { canonicalJsonl, type Row, sha256 } from "../scripts/lib/rebuild-data";
import { comparisons } from "../scripts/rebuild/36-upstream-surface";
import {
	DISPOSITIONS_TSV,
	dispositionFindings,
	parseDispositions,
} from "../scripts/rebuild/lib/host-bump";
import {
	MANIFEST_TSV,
	parseManifestTsv,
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
// for the tracked host). These tests hold the surface list to its generator
// and prove that each check fails for the reason it states.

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

/** The upstream app files that a YEN overlay replaces. */
const REPLACED_APP_FILES = [
	"macos/Assets.xcassets/AccentColor.colorset/Contents.json",
	"macos/Sources/App/AppDelegate.swift",
	"macos/Sources/App/MainMenu.xib",
	"macos/Sources/Features/About/AboutController.swift",
	"macos/Sources/Features/About/AboutView.swift",
	"macos/Sources/Features/App Intents/CommandPaletteIntent.swift",
	"macos/Sources/Features/App Intents/Entities/CommandEntity.swift",
	"macos/Sources/Features/App Intents/GetTerminalDetailsIntent.swift",
	"macos/Sources/Features/App Intents/GhosttyIntentError.swift",
	"macos/Sources/Features/App Intents/IntentPermission.swift",
	"macos/Sources/Features/App Intents/KeybindIntent.swift",
	"macos/Sources/Features/Command Palette/CommandPalette.swift",
	"macos/Sources/Features/Command Palette/TerminalCommandPalette.swift",
	"macos/Sources/Features/QuickTerminal/QuickTerminalRestorableState.swift",
	"macos/Sources/Features/QuickTerminal/QuickTerminalWindow.swift",
	"macos/Sources/Features/Splits/TerminalSplitTreeView.swift",
	"macos/Sources/Features/Terminal/TerminalRestorable.swift",
	"macos/Sources/Features/Terminal/TerminalView.swift",
	"macos/Sources/Features/Terminal/TerminalViewContainer.swift",
	"macos/Sources/Features/Update/UpdateController.swift",
	"macos/Sources/Features/Update/UpdateDelegate.swift",
	"macos/Tests/Ghostty/ConfigTests.swift",
	"macos/Tests/Ghostty/ShellTests.swift",
	"macos/Tests/Helpers/TemporaryConfig.swift",
	"macos/Tests/Helpers/TransferablePasteboardTests.swift",
	"macos/Tests/NSPasteboardTests.swift",
	"macos/Tests/NSScreenTests.swift",
	"macos/Tests/Splits/SplitTreeTests.swift",
	"macos/Tests/Splits/TerminalSplitDropZoneTests.swift",
	"macos/Tests/Terminal/TerminalViewContainerTests.swift",
	"macos/Tests/Update/UpdateStateTests.swift",
];

test("the bump check watches each upstream app file that an overlay replaces", () => {
	const watched = new Set(
		parseManifestTsv(text(MANIFEST_TSV)).entries.map((e) => e.path),
	);
	expect(REPLACED_APP_FILES.filter((path) => !watched.has(path))).toEqual([]);
});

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
	].map((p) => `${p}\t${blob(from, p)}\tyen-app/inherited/${p}`);
	writeFileSync(
		manifest,
		[`# revision=${from}`, "# scope=macos/", ...entries, ""].join("\n"),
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
		expect(r.out).toContain("changed=1 renamed=1 removed=1 added=1 findings=4");
		// A file outside the scope, and one the list does not name, need nothing.
		expect(r.out).not.toContain("src/other.zig");
		expect(r.out).not.toContain("r.swift");
	});

	test("with a disposition for each change it passes and prints the receipt", () => {
		const r = run(disp("complete", complete));
		expect(r.status).toBe(0);
		expect(r.out).toContain(
			`RAN|upstream-inherited-bump|from=${from.slice(0, 12)} to=${to.slice(0, 12)} changed=1 renamed=1 removed=1 added=1 disposed=4 findings=0`,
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

	test("each committed disposition is well formed", () => {
		expect(
			dispositionFindings([], parseDispositions(text(DISPOSITIONS_TSV))),
		).toEqual([]);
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

	test("the committed list matches its record", () => {
		const set = rows(USF_SET_FILE);
		const record = JSON.parse(text(SURFACE_RECORD)) as {
			revision: string;
			set_sha256: string;
			counts: Record<string, number>;
			sources: Record<string, { sha256: string }>;
			comparisons: Record<string, unknown>;
		};
		expect(record.revision).toBe(pin);
		expect(sha256(canonicalJsonl(set))).toBe(record.set_sha256);
		const counts: Record<string, number> = {};
		for (const r of set)
			counts[String(r.kind)] = (counts[String(r.kind)] ?? 0) + 1;
		expect(counts).toEqual(record.counts);
		expect(record.comparisons).toEqual(comparisons(set as never[]));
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
	const files = `RAN|upstream-inherited-bump|from=${tracked12} to=${pin12} changed=2 renamed=0 removed=1 added=1 disposed=4 findings=0`;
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
			// One run of the script passes bun's 5 s default on a loaded host.
		}, 30_000);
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
