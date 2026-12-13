import { describe, expect, test } from "bun:test";
import {
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	machinePrivacyContext,
	privacyFindings,
	sha256,
} from "../scripts/lib/rebuild-data";
import { failureLine } from "../scripts/rebuild/67-zmx-experiment";
import {
	classify,
	ENGINE_MARKERS,
	embedderNames,
	type FileFacts,
	judge,
	markersIn,
	parseNm,
	parseOtoolL,
	type Role,
	type Surfaces,
} from "../scripts/rebuild/lib/linked-engines";
import { accessProof, zonDeps } from "../scripts/rebuild/lib/zmx-build";
import {
	engineSites,
	needFacts,
	pageText,
	quote,
	testRanges,
} from "../scripts/rebuild/lib/zmx-options";
import {
	changeOneByte,
	compareReplay,
	normalize,
	STREAMS,
} from "../scripts/rebuild/lib/zmx-replay";
import {
	enginePin,
	recipeBuild,
	recipeEdits,
	shellWords,
	zmxPin,
} from "../scripts/rebuild/lib/zmx-source";
import {
	engineInputId,
	NEXT_RELEASE_ACCEPTS,
	readInputs,
} from "../scripts/rebuild/lib/zmx-trace";

// zmx is the session daemon, and the rebuild must know which engine each
// executable links and that zmx builds without the generated app tree
// (_docs/16-rebuild.md → zmx and linked engines). These offline tests hold the
// committed records to their generators' rules and prove each verifier rule
// fails for the reason it states.

const root = process.cwd();
const read = (rel: string) => readFileSync(join(root, rel), "utf8");
const jsonl = (rel: string) =>
	read(rel)
		.trim()
		.split("\n")
		.map((l) => JSON.parse(l) as Record<string, unknown>);

describe("committed records match their generators", () => {
	test("each record's set digest is the digest of its rows file", () => {
		for (const [rows, record] of [
			["rebuild/rows/zmx-trace.jsonl", "rebuild/zmx/trace.json"],
			["rebuild/rows/zmx-options.jsonl", "rebuild/zmx/options.json"],
		] as const) {
			const digest = (JSON.parse(read(record)) as { set_digest: string })
				.set_digest;
			expect(`${rows} ${sha256(read(rows))}`).toBe(`${rows} ${digest}`);
		}
	});

	test("the trace records every recipe edit and the pinned input id", () => {
		const rows = jsonl("rebuild/rows/zmx-trace.jsonl");
		const edits = recipeEdits(read("scripts/48-vendor-zmx.sh")).map(
			(e) => e.key,
		);
		expect(
			rows
				.filter((r) => r.step === "edit")
				.map((r) => String(r.subject))
				.sort(),
		).toEqual([...edits].sort());
		const id = rows.find((r) => r.step === "input-id")?.facts as {
			recomputed: string;
		};
		expect(id.recomputed).toBe(zmxPin().build_input_id);
	});

	test("the next-release rules cite only recorded proofs and edits", () => {
		const trace = JSON.parse(read("rebuild/zmx/trace.json")) as {
			attach_contract: { id: string }[];
			next_release_accepts: unknown;
		};
		const known = new Set([
			...trace.attach_contract.map((p) => p.id),
			...jsonl("rebuild/rows/zmx-trace.jsonl")
				.filter((r) => r.step === "edit")
				.map((r) => String(r.subject)),
		]);
		expect(trace.next_release_accepts).toEqual(NEXT_RELEASE_ACCEPTS);
		for (const a of NEXT_RELEASE_ACCEPTS)
			for (const id of a.because)
				expect(`${id} ${known.has(id)}`).toBe(`${id} true`);
	});

	test("exactly one option is recommended, and the options record agrees", () => {
		const rows = jsonl("rebuild/rows/zmx-options.jsonl");
		const picked = rows.filter((r) => r.recommended === "yes");
		const record = JSON.parse(read("rebuild/zmx/options.json")) as {
			recommended: string;
			sites: unknown[];
		};
		expect(picked.map((r) => r.option)).toEqual([record.recommended]);
		const cAbi = rows.find((r) => r.option === "release-c-abi");
		expect(cAbi?.call_sites_changed).toBe(record.sites.length);
	});

	test("the experiment read nothing outside its roots and its replay matched", () => {
		const exp = JSON.parse(read("rebuild/zmx/experiment.json")) as {
			access: { inputs: number; outside: string[] };
			attempts: { exit: number }[];
		};
		expect(exp.access.inputs).toBeGreaterThan(0);
		expect(exp.access.outside).toEqual([]);
		expect(exp.attempts.map((a) => a.exit)).toEqual([1, 0]);
		const replay = JSON.parse(read("rebuild/zmx/replay.json")) as {
			streams: { name: string; equal: boolean; shipped: { sha256: string } }[];
			negative_control: { replay_equal: boolean };
		};
		expect(replay.streams.map((s) => s.name)).toEqual(
			STREAMS.map((s) => s.name),
		);
		expect(replay.streams.every((s) => s.equal)).toBe(true);
		expect(replay.negative_control.replay_equal).toBe(false);
		for (const s of replay.streams)
			expect(
				sha256(readFileSync(join(root, `rebuild/zmx/replay/${s.name}.replay`))),
			).toBe(s.shipped.sha256);
	});
});

describe("engine input id", () => {
	test("the recomputation equals the baseline", () => {
		const pin = enginePin();
		expect(engineInputId(pin.commit, pin.archive, readInputs(root))).toBe(
			zmxPin().build_input_id,
		);
	});

	test("one changed input byte changes the id", () => {
		const pin = enginePin();
		const inputs = readInputs(root);
		const first = inputs[0] as { rel: string; bytes: Uint8Array };
		const changed = [
			{ rel: first.rel, bytes: changeOneByte(first.bytes, 0) },
			...inputs.slice(1),
		];
		expect(engineInputId(pin.commit, pin.archive, changed)).not.toBe(
			zmxPin().build_input_id,
		);
	});
});

const SURFACES: Surfaces = {
	embedder: new Set(["yen_surface_new"]),
	released: new Set(["ghostty_terminal_new", "ghostty_terminal_free"]),
};

const NM_EMBEDDER = `0000000100001000 T _yen_surface_new
0000000100002000 T _main
                 U _objc_msgSend
`;
const NM_RELEASE_STATIC = `0000000100001000 T _ghostty_terminal_new
0000000100001100 T _ghostty_terminal_free
`;
const NM_PRIVATE = `                 U _ghostty_simd_decode_utf8
`;
const NM_RELEASE_DYNAMIC = `                 U _ghostty_terminal_new
`;
const OTOOL_SYSTEM = `/x/zmx:
	/usr/lib/libSystem.B.dylib (compatibility version 1.0.0, current version 1356.0.0)
`;
const OTOOL_RELEASE = `/x/zmx:
	@rpath/libghostty-vt.1.dylib (compatibility version 1.0.0, current version 1.0.2)
	/usr/lib/libSystem.B.dylib (compatibility version 1.0.0, current version 1356.0.0)
`;

function facts(
	path: string,
	role: Role,
	nm: string,
	otool: string,
	markers: string[] = [],
): FileFacts {
	return {
		path,
		role,
		symbols: parseNm(nm),
		dylibs: parseOtoolL(otool),
		markers,
	};
}

const ALL_MARKERS = [...ENGINE_MARKERS];
const app = facts("Contents/MacOS/yen", "app-main", NM_EMBEDDER, OTOOL_SYSTEM);
const zmx = facts(
	"Contents/Resources/bin/zmx",
	"separate-process",
	"",
	OTOOL_SYSTEM,
	ALL_MARKERS,
);
const problems = (
	files: FileFacts[],
	mode: "reference" | "direct" = "reference",
) =>
	judge(files, SURFACES, mode).flatMap((v) =>
		v.problems.map((p) => `${v.path}: ${p}`),
	);

describe("linked-engine verifier", () => {
	test("the parsers read nm and otool output", () => {
		const nm = parseNm(NM_EMBEDDER);
		expect([...nm.defined].sort()).toEqual(["main", "yen_surface_new"]);
		expect([...nm.undefined]).toEqual(["objc_msgSend"]);
		expect(parseOtoolL(OTOOL_RELEASE)).toEqual([
			"@rpath/libghostty-vt.1.dylib",
			"/usr/lib/libSystem.B.dylib",
		]);
		expect(
			markersIn(new TextEncoder().encode(`x${ALL_MARKERS.join("\0")}`)),
		).toEqual(ALL_MARKERS);
	});

	test("the reference shape passes: one internal engine in the app, the Zig module in zmx", () => {
		expect(classify(app, SURFACES).families).toEqual(["internal-framework"]);
		expect(classify(zmx, SURFACES).families).toEqual(["zig-module"]);
		expect(problems([app, zmx])).toEqual([]);
	});

	test("a direct build with the released static library passes", () => {
		const direct = facts(
			"Contents/MacOS/yen",
			"app-main",
			NM_RELEASE_STATIC,
			OTOOL_SYSTEM,
			ALL_MARKERS,
		);
		expect(classify(direct, SURFACES).families).toEqual(["release-static"]);
		expect(problems([direct, zmx], "direct")).toEqual([]);
	});

	test("two engines in one executable fail", () => {
		const two = facts(
			"Contents/Resources/bin/zmx",
			"separate-process",
			NM_RELEASE_DYNAMIC,
			OTOOL_RELEASE,
			ALL_MARKERS,
		);
		expect(problems([app, two])).toEqual([
			"Contents/Resources/bin/zmx: two engines in one executable: release-dynamic, zig-module",
		]);
	});

	test("a private engine import fails", () => {
		const priv = facts(
			"Contents/Resources/bin/zmx",
			"separate-process",
			NM_PRIVATE,
			OTOOL_SYSTEM,
			ALL_MARKERS,
		);
		expect(problems([app, priv])).toEqual([
			"Contents/Resources/bin/zmx: private import: ghostty_simd_decode_utf8",
		]);
	});

	test("an unbranded copy of the internal engine fails in a direct build", () => {
		const surfaces: Surfaces = {
			embedder: embedderNames(
				[
					{ name: "ghostty_surface_new", mirror_name: "yen_surface_new" },
					// A name the released headers declare is never an embedder name.
					{ name: "ghostty_terminal_new", mirror_name: "yen_terminal_new" },
				],
				SURFACES.released,
			),
			released: SURFACES.released,
		};
		expect([...surfaces.embedder].sort()).toEqual([
			"ghostty_surface_new",
			"yen_surface_new",
			"yen_terminal_new",
		]);
		const unbranded = facts(
			"Contents/MacOS/yen",
			"app-main",
			`${NM_RELEASE_STATIC}0000000100003000 T _ghostty_surface_new\n`,
			OTOOL_SYSTEM,
		);
		expect(
			judge([unbranded, zmx], surfaces, "direct").flatMap((v) => v.problems),
		).toEqual([
			"two engines in one executable: internal-framework, release-static",
			"internal-framework symbols in a direct build",
		]);
		// With the branded names alone the same file passes, which is the gap.
		expect(problems([unbranded, zmx], "direct")).toEqual([]);
	});

	test("some of the marker strings are not a static copy", () => {
		const partial = facts(
			"Contents/Resources/bin/zmx",
			"separate-process",
			"",
			OTOOL_SYSTEM,
			ALL_MARKERS.slice(1),
		);
		expect(classify(partial, SURFACES).static_copy).toBe(false);
		expect(problems([app, partial])).toEqual([
			"Contents/Resources/bin/zmx: missing engine",
		]);
	});

	test("a link of the released library counts with no visible import", () => {
		const linked = facts(
			"Contents/Resources/bin/zmx",
			"separate-process",
			"",
			OTOOL_RELEASE,
			ALL_MARKERS,
		);
		expect(classify(linked, SURFACES).families).toEqual([
			"release-dynamic",
			"zig-module",
		]);
		expect(problems([app, linked])).toEqual([
			"Contents/Resources/bin/zmx: two engines in one executable: release-dynamic, zig-module",
		]);
	});

	test("a missing engine fails", () => {
		const bare = facts(
			"Contents/Resources/bin/zmx",
			"separate-process",
			"",
			OTOOL_SYSTEM,
		);
		expect(problems([app, bare])).toEqual([
			"Contents/Resources/bin/zmx: missing engine",
		]);
	});

	test("an engine in another file and internal symbols in a direct build fail", () => {
		const extra = facts(
			"Contents/Frameworks/x.dylib",
			"other",
			NM_RELEASE_STATIC,
			OTOOL_SYSTEM,
		);
		expect(problems([app, zmx, extra])).toEqual([
			"Contents/Frameworks/x.dylib: duplicate engine outside the app and zmx: release-static",
		]);
		expect(problems([app, zmx], "direct")).toEqual([
			"Contents/MacOS/yen: internal-framework symbols in a direct build",
		]);
		expect(problems([zmx])).toEqual([
			"(bundle): expected one app main executable, found 0",
		]);
	});
});

describe("replay comparison", () => {
	test("a committed replay equals itself, and one changed byte is found", () => {
		const bytes = new Uint8Array(
			readFileSync(join(root, "rebuild/zmx/replay/colors.replay")),
		);
		expect(normalize(bytes)).toEqual(bytes);
		expect(compareReplay(bytes, bytes)).toEqual({
			equal: true,
			first_difference: null,
		});
		expect(compareReplay(bytes, changeOneByte(bytes, 7))).toEqual({
			equal: false,
			first_difference: 7,
		});
		expect(compareReplay(bytes, bytes.subarray(0, bytes.length - 1))).toEqual({
			equal: false,
			first_difference: bytes.length - 1,
		});
	});
});

const ZIG_FIXTURE = `const std = @import("std");
pub const ghostty_vt = @import("ghostty-vt");
pub fn make(io: std.Io, alloc: std.mem.Allocator) !ghostty_vt.Terminal {
    var term = try ghostty_vt.Terminal.init(io, alloc, .{ .cols = 80, .rows = 24 });
    term.resize(alloc, .{ .cols = 81, .rows = 24 }) catch {};
    return term;
}
pub fn run(io: std.Io, alloc: std.mem.Allocator) !void {
    _ = try make(io, alloc);
}
fn helperForTests(term: *ghostty_vt.Terminal) void {
    term.flags.shell_redraws_prompt = .false; // only tests call this
}
test "make works" {
    var term = try make(std.testing.io, std.testing.allocator);
    helperForTests(&term);
    term.deinit(std.testing.allocator);
}
`;

describe("zmx call-site scan", () => {
	test("sites outside test code are found and test-only helpers are skipped", () => {
		const files = [{ path: "src/x.zig", text: ZIG_FIXTURE }];
		expect(testRanges(files).get("src/x.zig")).toEqual([
			[11, 13],
			[14, 18],
		]);
		const sites = engineSites(files);
		expect(sites.map((s) => `${s.line} ${s.need}`)).toEqual([
			"3 terminal-type",
			"4 terminal-create",
			"5 resize",
		]);
		expect(
			needFacts(sites, "GhosttyTerminal ghostty_terminal_new").map(
				(n) => `${n.need} ${n.in_headers}`,
			),
		).toEqual(["terminal-create true", "terminal-type true", "resize false"]);
	});

	test("an engine use no need explains fails", () => {
		const files = [
			{
				path: "src/y.zig",
				text: "pub fn f() void {\n    _ = ghostty_vt.Unknown.thing;\n}\n",
			},
		];
		expect(() => engineSites(files)).toThrow("has no need");
	});

	test("promises are quoted from the page text, and a missing sentence fails", () => {
		const text = pageText(
			"<p>ABI</p><p>The C ABI is stable. A program keeps working.</p>",
		);
		expect(quote(text, "The C ABI is stable", "p.html")).toBe(
			"The C ABI is stable.",
		);
		expect(() => quote(text, "Zig module is stable", "p.html")).toThrow(
			"no longer says",
		);
	});
});

describe("recipe and build helpers", () => {
	test("the name check is read only from the counting gate and its call in build_zmx", () => {
		// A quiet `strings | grep -q` under pipefail reads a match as a pass, so
		// the trace records the gate only in its counting form, and only while
		// build_zmx calls it.
		const recipe = read("scripts/48-vendor-zmx.sh");
		const call = 'zmx_build_name_free "$arm64" ||';
		const fn = /^zmx_build_name_free\(\) \{[\s\S]*?^\}\n/m;
		expect(recipe.split(call)).toHaveLength(2);
		expect(fn.test(recipe)).toBe(true);
		expect(recipeBuild(recipe).upstream_name_check).toBe(
			'zmx_strings_count "$1" "ghostty" i',
		);
		const moved = "name check moved";
		expect(() => recipeBuild(recipe.replace(call, "true ||"))).toThrow(moved);
		expect(() => recipeBuild(recipe.replace(fn, ""))).toThrow(moved);
		const quiet = recipe
			.replace(fn, "")
			.replace(
				call,
				'if strings "$arm64" | grep -qi "ghostty"; then return 1; fi; true ||',
			);
		expect(() => recipeBuild(quiet)).toThrow(moved);
	});

	test("shell words honor quotes and continuations", () => {
		expect(shellWords(`patch_anchor "$f" 'a b' "c\\"d" \\\n  2`)).toEqual([
			["patch_anchor", "$f", "a b", 'c"d', "2"],
		]);
	});

	test("zon dependencies and the failure line are read", () => {
		expect(
			zonDeps(`.ghostty = .{ .url = "git+https://e/x#1", .hash = "g-1" },`),
		).toEqual([{ name: "ghostty", url: "git+https://e/x#1", hash: "g-1" }]);
		expect(
			failureLine(
				'info: x\npanic: unable to find module "yen-vt" in /r/b\n',
				"/r",
			),
		).toBe('panic: unable to find module "yen-vt" in <build root>/b');
	});

	test("the access proof lists a path outside the named roots or under a forbidden one", () => {
		const entry = (path: string, prefix: number) => {
			const head = new Uint8Array(41);
			head[40] = prefix << 2;
			return Buffer.concat([head, Buffer.from(`${path}\0`)]);
		};
		const manifest = Buffer.concat([
			entry("/sys/pkg/a.zig", 0),
			entry("/elsewhere/b.zig", 0),
			entry("/sys/yen-terminal/c.zig", 0),
			entry("std/std.zig", 1),
			Buffer.from([0]),
		]);
		const dir = mkdtempSync(join(tmpdir(), "yen-zmx-access-"));
		try {
			mkdirSync(join(dir, "h"));
			writeFileSync(
				join(dir, "h", "0123456789abcdef0123456789abcdef"),
				manifest,
			);
			expect(accessProof([dir], { system: "/sys" }, ["yen-terminal/"])).toEqual(
				{
					manifests: 1,
					inputs: 4,
					by_root: { system: 1, "zig-lib": 1 },
					outside: ["/elsewhere/b.zig", "/sys/yen-terminal/c.zig"],
				},
			);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});
});

describe("privacy", () => {
	test("every committed zmx and linked-engine file passes the privacy check", () => {
		const context = machinePrivacyContext();
		const files = [
			"rebuild/rows/zmx-trace.jsonl",
			"rebuild/rows/zmx-options.jsonl",
			"rebuild/rows/linked-engines.jsonl",
			...readdirSync(join(root, "rebuild/zmx"), { recursive: true })
				.map(String)
				.filter((f) => /\.(json|patch|replay)$/.test(f))
				.map((f) => `rebuild/zmx/${f}`),
			...readdirSync(join(root, "scripts/rebuild"))
				.filter((f) => /^6[5-9]-/.test(f))
				.map((f) => `scripts/rebuild/${f}`),
			...readdirSync(join(root, "scripts/rebuild/lib"))
				.filter((f) => /^(zmx|linked)-/.test(f))
				.map((f) => `scripts/rebuild/lib/${f}`),
		];
		expect(files.length).toBeGreaterThan(20);
		for (const file of files)
			expect(
				`${file}: ${privacyFindings(read(file), file, context)
					.map((f) => f.problem)
					.join(", ")}`,
			).toBe(`${file}: `);
	});
});
