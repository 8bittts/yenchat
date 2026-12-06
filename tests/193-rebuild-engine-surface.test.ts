import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { canonicalJsonl, type Row, sha256 } from "../scripts/lib/rebuild-data";
import { parseBaselineText } from "../scripts/lib/rebuild-reference";
import { buildClassification } from "../scripts/rebuild/33-engine-classification";
import {
	CLASS_RECORD_FILE,
	CLASS_SET_FILE,
	classify,
	coverageFindings,
	releaseFindings,
} from "../scripts/rebuild/lib/engine-classify";
import {
	digestMap,
	KEY_TABLE,
	MIRROR_DIR,
	type MirrorInputs,
	ownerCounts,
	readMirrorInputs,
	type SwiftFile,
	UPSTREAM_SWIFT_FILE,
	USED_RECORD_FILE,
	USED_SET_FILE,
	usedSummary,
	usedSurfaceRows,
} from "../scripts/rebuild/lib/engine-used";
import { requireGeneratedPath } from "../scripts/rebuild/lib/generated-tree";
import { lexSwift } from "../scripts/rebuild/lib/swift-lex";
import {
	BUILD_INFO_FILE,
	RELEASE_RECORD_FILE,
	RELEASE_SET_FILE,
} from "../scripts/rebuild/lib/vt-release";

// The rebuild plan's Phase 1 classification (_docs/todos.md, "Build YEN
// directly on libghostty") decides how much engine code YEN must own, so every
// called embedder function needs exactly one provider, a `library` or
// `host-callback` row must name something the release really declares, and a
// committed set that no longer matches its generator's inputs must fail.
// _docs/16-rebuild.md → Engine surface owns the rules.

const repoRoot = process.cwd();

function text(path: string): string {
	return readFileSync(join(repoRoot, path), "utf8");
}

function json<T = Record<string, unknown>>(path: string): T {
	return JSON.parse(text(path)) as T;
}

function rows(file: string): Row[] {
	return text(`rebuild/${file}`)
		.split("\n")
		.filter(Boolean)
		.map((line) => JSON.parse(line) as Row);
}

const used = rows(USED_SET_FILE);
const release = rows(RELEASE_SET_FILE);
const classes = rows(CLASS_SET_FILE);
const reference = json<{
	engine: { commit: string };
	libghostty_vt: {
		version: string;
		artifacts: { name: string; sha256: string }[];
	};
}>("rebuild/reference.json");
const xcframeworkName = `ghostty-vt-${reference.libghostty_vt.version}.xcframework.zip`;
const pinnedXcframework = reference.libghostty_vt.artifacts.find(
	(a) => a.name === xcframeworkName,
)?.sha256;

function problems(findings: { where: string; problem: string }[]): string[] {
	return findings.map((f) => `${f.where}: ${f.problem}`);
}

describe("used engine surface", () => {
	const record = json<{
		engine_commit: string;
		rows_sha256: string;
		kinds: unknown;
		mirror_header_sha256: string;
		swift_files: unknown;
	}>(USED_RECORD_FILE);

	test("the rows are the bytes the generator recorded", () => {
		expect(sha256(text(`rebuild/${USED_SET_FILE}`))).toBe(record.rows_sha256);
		expect(usedSummary(used)).toEqual(
			record.kinds as ReturnType<typeof usedSummary>,
		);
		expect(record.engine_commit).toBe(reference.engine.commit);
	});

	test("every kind the plan names is listed, and every called function has sites", () => {
		const kinds = new Set(used.map((r) => r.kind));
		for (const kind of [
			"function",
			"action-tag",
			"binding-action",
			"config-key",
			"cli-action",
			"callback",
		]) {
			expect(kinds.has(kind)).toBe(true);
		}
		for (const row of used.filter((r) => r.kind === "function")) {
			const sites =
				Number(row.sites_inherited) +
				Number(row.sites_patched) +
				Number(row.sites_yen);
			expect(`${row.name} ${row.used}`).toBe(`${row.name} ${sites > 0}`);
		}
	});

	test("the mirror, when present, still yields exactly the committed rows", () => {
		const mirror = join(repoRoot, MIRROR_DIR);
		if (
			!requireGeneratedPath(
				join(mirror, "include/yen.h"),
				"the engine-used surface check",
				"run scripts/10-update-ghostty.sh",
			)
		)
			return;
		const baseline = parseBaselineText(text("yen-terminal/.ghostty-baseline"));
		expect(baseline.upstream_commit).toBe(record.engine_commit);
		const digests = digestMap(
			json<{ files: { path: string; sha256: string }[] }>(UPSTREAM_SWIFT_FILE)
				.files,
		);
		const inputs = readMirrorInputs(mirror, digests);
		expect(sha256(inputs.header)).toBe(record.mirror_header_sha256);
		expect(ownerCounts(inputs.files)).toEqual(
			record.swift_files as ReturnType<typeof ownerCounts>,
		);
		expect(canonicalJsonl(usedSurfaceRows(inputs))).toBe(
			text(`rebuild/${USED_SET_FILE}`),
		);
	}, 60_000);
});

describe("released libghostty-vt surface", () => {
	const record = json<{
		rows_sha256: string;
		effects: number;
		version: string;
		xcframework: { name: string; sha256: string };
		kinds: Record<string, number>;
	}>(RELEASE_RECORD_FILE);

	test("the rows are the bytes the generator recorded from the pinned XCFramework", () => {
		expect(sha256(text(`rebuild/${RELEASE_SET_FILE}`))).toBe(
			record.rows_sha256,
		);
		expect(record.version).toBe(reference.libghostty_vt.version);
		expect(record.xcframework).toEqual({
			name: xcframeworkName,
			sha256: String(pinnedXcframework),
		});
		const counts: Record<string, number> = {};
		for (const row of release)
			counts[String(row.kind)] = (counts[String(row.kind)] ?? 0) + 1;
		expect(counts).toEqual(record.kinds);
	});

	test("the 19 effects of the effects guide are terminal options with callback types", () => {
		const callbackTypes = new Set(
			release.filter((r) => r.kind === "callback").map((r) => r.name),
		);
		const effects = release.filter(
			(r) =>
				r.enum === "GhosttyTerminalOption" && callbackTypes.has(r.value_type),
		);
		expect(effects.length).toBe(19);
		expect(record.effects).toBe(19);
	});

	test("ghostty_build_info() ran against the pinned XCFramework and reports every feature", () => {
		const info = json<{
			evidence: string;
			compiled_against: string;
			xcframework: { sha256: string };
			values: Record<string, { value: string; result: number | null }>;
		}>(BUILD_INFO_FILE);
		expect(info.evidence).toBe("executed");
		expect(info.xcframework.sha256).toBe(String(pinnedXcframework));
		expect(info.compiled_against).toBe(reference.libghostty_vt.version);
		expect(info.values.ghostty_version?.value).toBe(
			reference.libghostty_vt.version,
		);
		for (const feature of release.filter((r) => r.kind === "feature")) {
			const value = info.values[String(feature.value_type)];
			expect(`${feature.name} ${value?.result}`).toBe(`${feature.name} 0`);
			expect(["true", "false"]).toContain(String(value?.value));
		}
	});
});

describe("engine surface classification", () => {
	test("the committed classification is its generator's output", () => {
		const built = buildClassification(repoRoot);
		expect(built.problems).toEqual([]);
		expect(built.rowsText).toBe(text(`rebuild/${CLASS_SET_FILE}`));
		expect(built.recordText).toBe(text(CLASS_RECORD_FILE));
	});

	test("every called embedder function and every other used item has exactly one row", () => {
		const called = used.filter((r) => r.kind === "function" && r.used === true);
		expect(called.length).toBeGreaterThan(0);
		expect(problems(coverageFindings(used, classes))).toEqual([]);
	});

	test("every library and host-callback row names something the release declares", () => {
		expect(problems(releaseFindings(classes, release))).toEqual([]);
		const providers = new Set(classes.map((r) => r.provider));
		expect([...providers].sort()).toEqual([
			"host-callback",
			"host-owned",
			"library",
		]);
	});

	test("dropping one classified function is reported", () => {
		const dropped = classes.find((r) => r.kind === "function");
		const remaining = classes.filter((r) => r !== dropped);
		expect(problems(coverageFindings(used, remaining))).toEqual([
			`function:${dropped?.name}: 0 classification rows`,
		]);
	});

	test("naming a symbol the release does not have is reported", () => {
		const target = classes.find((r) => r.provider === "library") as Row;
		const edited = classes.map((r) =>
			r === target ? { ...r, replacement: ["ghostty_terminal_teleport"] } : r,
		);
		expect(problems(releaseFindings(edited, release))).toEqual([
			`${target.id}: ghostty_terminal_teleport is not released`,
		]);
		const symbol = (target.replacement as string[])[0];
		const withoutSymbol = release.filter((r) => r.name !== symbol);
		expect(problems(classify(used, withoutSymbol).findings)).toContain(
			`${target.kind}:${target.name}: ${symbol} is not in the released headers`,
		);
	});

	test("a hand edit of the classification is not the generator's output", () => {
		const built = buildClassification(repoRoot);
		const edited = text(`rebuild/${CLASS_SET_FILE}`).replace(
			'"provider":"host-owned"',
			'"provider":"library"',
		);
		expect(edited).not.toBe(text(`rebuild/${CLASS_SET_FILE}`));
		expect(built.rowsText).not.toBe(edited);
	});
});

// A synthetic mirror: one declared-but-unclassified function
// (yen_surface_refresh) and one classified function (yen_app_tick).
const HEADER = [
	"typedef enum {",
	"  YEN_ACTION_RING_BELL,",
	"} yen_action_tag_e;",
	"typedef struct {",
	"  yen_runtime_wakeup_cb wakeup_cb;",
	"} yen_runtime_config_s;",
	"YEN_API void yen_app_tick(yen_app_t);",
	"YEN_API void yen_surface_refresh(yen_surface_t);",
	"",
].join("\n");
const BINDING = [
	"pub const Action = union(enum) {",
	"    reset,",
	'    pub const Key = @typeInfo(Action).@"union".tag_type.?;',
	"};",
].join("\n");
const CLI = [
	"pub const Action = enum {",
	"    version,",
	"    pub fn tier(self: Action) ActionTier {",
	"        return switch (self) {",
	"            else => .public,",
	"        };",
	"    }",
	"};",
].join("\n");

function swift(
	path: string,
	source: string,
	owner: SwiftFile["owner"],
): SwiftFile {
	const lexed = lexSwift(source);
	return {
		path,
		owner,
		code: lexed.code,
		lines: source.split("\n"),
		literals: lexed.literals,
	};
}

function syntheticMirror(extra: string): MirrorInputs {
	return {
		header: HEADER,
		binding: BINDING,
		cli: CLI,
		files: [
			swift(KEY_TABLE, "let a = 1\n", "yen"),
			swift(
				"macos/Sources/App.swift",
				`func run(app: yen_app_t) {\n  yen_app_tick(app)\n${extra}}\n`,
				"patched",
			),
		],
	};
}

describe("used-surface extraction", () => {
	test("adding one unclassified call is reported", () => {
		const base = usedSurfaceRows(syntheticMirror(""));
		const unclassified = (r: Row[]) =>
			problems(classify(r, release).findings).filter((p) =>
				p.endsWith("used item has no classification"),
			);
		expect(unclassified(base)).toEqual([]);
		const added = usedSurfaceRows(
			syntheticMirror("  yen_surface_refresh(surface)\n"),
		);
		expect(unclassified(added)).toEqual([
			"function:ghostty_surface_refresh: used item has no classification",
		]);
	});

	test("a changed mirror no longer yields the committed rows", () => {
		const base = canonicalJsonl(usedSurfaceRows(syntheticMirror("")));
		const changed = canonicalJsonl(
			usedSurfaceRows(syntheticMirror("  yen_surface_refresh(surface)\n")),
		);
		expect(changed).not.toBe(base);
	});

	test("a name in a comment or a string is not a call site", () => {
		const source = [
			"// yen_surface_refresh(surface)",
			"/* yen_surface_refresh(surface) /* nested */ */",
			'let s = "yen_surface_refresh(\\(yen_app_tick(app)))"',
			"",
		].join("\n");
		const rowsOut = usedSurfaceRows(syntheticMirror(source));
		const get = (name: string) => rowsOut.find((r) => r.name === name);
		expect(get("ghostty_surface_refresh")?.used).toBe(false);
		expect(get("ghostty_app_tick")?.sites_patched).toBe(2);
	});

	test("call sites are split by the owner of the calling file", () => {
		const inputs = syntheticMirror("");
		inputs.files.push(
			swift("macos/Sources/Mine.swift", "yen_app_tick(app)\n", "yen"),
		);
		inputs.files.push(
			swift("macos/Sources/Theirs.swift", "yen_app_tick(app)\n", "inherited"),
		);
		const tick = usedSurfaceRows(inputs).find(
			(r) => r.name === "ghostty_app_tick",
		);
		expect([
			tick?.sites_inherited,
			tick?.sites_patched,
			tick?.sites_yen,
		]).toEqual([1, 1, 1]);
	});
});
