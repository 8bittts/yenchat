import { afterAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
	chmodSync,
	cpSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { RULES } from "../scripts/rebuild/11-gate-predicates";
import { buildSources } from "../scripts/rebuild/42-adapter-operations";
import { ALIASES, aliasFindings } from "../scripts/rebuild/53-tracked-host";
import { extractReference } from "../scripts/rebuild/60-persisted-state";
import {
	checkProof,
	DEFECTS,
	proofContext,
} from "../scripts/rebuild/72-baseline-defects";
import {
	REPLAY_CACHE_ENV,
	replayBytes,
} from "../scripts/rebuild/lib/reference-replay";
import { packagesOf } from "../scripts/rebuild/lib/rollback-build";
import { mirrorCorpus } from "../scripts/rebuild/lib/upgrade-corpus";

// A gate that reads the generated tree fails when the path it reads is gone
// (_docs/16-rebuild.md → Generated-tree predicates). 47-path-gates.ts runs
// the predicates it can read as one test of one path, and tests/203 runs the
// required-path manifest; this file runs the rest, each once with its path
// and once without it.

const root = join(import.meta.dir, "..");
const scratch: string[] = [];
afterAll(() => {
	for (const dir of scratch) rmSync(dir, { force: true, recursive: true });
});

function tmp(): string {
	const dir = mkdtempSync(join(tmpdir(), "yen-absent-path-"));
	scratch.push(dir);
	return dir;
}

function put(path: string, body = "", mode = 0o644): void {
	mkdirSync(dirname(path), { recursive: true });
	writeFileSync(path, body);
	chmodSync(path, mode);
}

function bash(
	script: string,
	cwd: string,
	args: string[] = [],
): { status: number | null; output: string } {
	const r = spawnSync("/bin/bash", ["-c", script, "bash", ...args], {
		cwd,
		encoding: "utf8",
		env: { HOME: cwd, NODE_ENV: "test", PATH: "/usr/bin:/bin", TMPDIR: cwd },
	});
	return { status: r.status, output: `${r.stdout}${r.stderr}` };
}

/** The lines of a script from the one that holds `from` to the next that is `to`. */
function lines(file: string, from: string, to: string): string {
	const all = readFileSync(join(root, file), "utf8").split("\n");
	const start = all.findIndex((l) => l.includes(from));
	const end = all.findIndex((l, i) => i >= start && l.trim() === to);
	if (start < 0 || end < 0) throw new Error(`${file}: no block from ${from}`);
	return all.slice(start, end + 1).join("\n");
}

/** The one line of a script that holds `text`. */
function line(file: string, text: string): string {
	const hits = readFileSync(join(root, file), "utf8")
		.split("\n")
		.filter((l) => l.includes(text));
	if (hits.length !== 1)
		throw new Error(`${file}: ${hits.length} lines hold ${text}`);
	return hits[0] as string;
}

const FAIL = 'fail() { echo "FAILED: $1"; }\n';

describe("the bundle gate", () => {
	const gate = "scripts/05-detect-failures.sh";

	test("fails without the bundled zmx and passes with it", () => {
		const dir = tmp();
		const script = `${FAIL}RESOURCES="$1"\n${line(gate, 'fail "zmx binary not bundled"')}`;
		expect(bash(script, dir, [dir]).output).toContain("FAILED: zmx");
		put(join(dir, "bin/zmx"), "", 0o755);
		expect(bash(script, dir, [dir]).output).toBe("");
	});

	test("fails without the update key that its signature check needs", () => {
		const script = `${FAIL}PUB_KEY="$1"\n${line(gate, 'fail "SUPublicEDKey missing"')}`;
		expect(bash(script, tmp(), [""]).output).toContain("FAILED: SUPublicEDKey");
		expect(bash(script, tmp(), ["key"]).output).toBe("");
	});
});

describe("the vendor and overlay steps", () => {
	test("stop the release without the engine's build file", () => {
		const block = lines(
			"scripts/lib/build-release-phases/02-prepare.sh",
			'if [ ! -f "ghostty/build.zig" ]; then',
			"fi",
		);
		const dir = tmp();
		const gone = bash(`${block}\necho passed`, dir);
		expect(gone.status).toBe(1);
		expect(gone.output).toContain("ghostty/build.zig not found");
		put(join(dir, "ghostty/build.zig"));
		expect(bash(`${block}\necho passed`, dir).output).toBe("passed\n");
	});

	test("name an AppleScript dictionary that is gone as a branding issue", () => {
		const gate = "scripts/04-verify-branding.sh";
		const script = `add_issue() { echo "ISSUE: $1"; }\nAPPLE_SCRIPT_SDEF="$1/YEN.sdef"\n${line(gate, "AppleScript dictionary missing at ghostty/macos/YEN.sdef")}`;
		const dir = tmp();
		expect(bash(script, dir, [dir]).output).toContain("ISSUE: AppleScript");
		put(join(dir, "YEN.sdef"));
		expect(bash(script, dir, [dir]).output).toBe("");
	});

	test("refuse an upstream CLAUDE.md that is still there", () => {
		const block = lines(
			"scripts/10-update-ghostty.sh",
			'if [ -e "$ghostty_dir/CLAUDE.md" ]',
			"fi",
		);
		const script = `check() { local ghostty_dir="$1"\n${block}\n}\ncheck "$1"`;
		const dir = tmp();
		expect(bash(script, dir, [dir]).status).toBe(0);
		put(join(dir, "CLAUDE.md"));
		expect(bash(script, dir, [dir]).status).toBe(1);
	});

	test("refuse a pre-rename AppleScript file beside the renamed ones", () => {
		const script = `FILES_RENAMED=11\nsource "$1"\nverify_overlay_renames\necho passed`;
		const lib = join(root, "scripts/lib/overlay-rename-preflight.sh");
		const dir = tmp();
		const apple = join(dir, "macos/Sources/Features/AppleScript");
		put(join(dir, "macos/YEN.sdef"));
		put(join(apple, "YEN.Input.Mods+AppleScript.swift"));
		expect(bash(script, dir, [lib]).output).toBe("passed\n");
		for (const stale of [
			join(dir, "macos/Ghostty.sdef"),
			join(apple, "Ghostty.Input.Mods+AppleScript.swift"),
		]) {
			put(stale);
			const r = bash(script, dir, [lib]);
			expect(r.status).toBe(1);
			expect(r.output).toContain("left stale Ghostty AppleScript paths");
			rmSync(stale);
		}
	});

	test("fail the hook check on a target that is gone", () => {
		const script = `source "$1"\nverify_overlay_required_hooks "$2" "$3" "AppDelegate" && echo passed`;
		const lib = join(root, "scripts/lib/overlay-verification.sh");
		for (const list of ["app-delegate-hooks.txt", "menu-shortcut-hooks.txt"]) {
			const hooks = join(root, "scripts/lib/overlay-data", list);
			const dir = tmp();
			const target = join(dir, "target.swift");
			const gone = bash(script, dir, [lib, target, hooks]);
			expect(gone.status).toBe(1);
			expect(gone.output).toContain("missing required hook");
			put(target, readFileSync(hooks, "utf8").replace(/\\/g, ""));
			expect(bash(script, dir, [lib, target, hooks]).output).toContain(
				"passed",
			);
		}
	});

	test("stop the overlay trace without a replica", () => {
		const dir = tmp();
		const r = bash('/bin/bash "$1" "$2" "$2/trace"', dir, [
			join(root, "scripts/rebuild/lib/trace-overlays.sh"),
			dir,
		]);
		expect(r.status).toBe(1);
		expect(r.output).toContain("replica is missing apply-overlays.sh");
	});
});

describe("the manual scripts", () => {
	test("the AppleScript check needs the bundle and its Info.plist", () => {
		const dir = tmp();
		const script = join(root, "scripts/manual/15-verify-applescript.sh");
		const run = (app: string) =>
			bash('/bin/bash "$1" --app "$2"', dir, [script, app]);
		const app = join(dir, "YEN.app");
		expect(run(app).status).toBe(1);
		expect(run(app).output).toContain("App bundle not found");
		mkdirSync(join(app, "Contents"), { recursive: true });
		expect(run(app).status).toBe(1);
		expect(run(app).output).toContain("missing Info.plist");
	});

	test("the verify copy needs a built app and the release entitlements", () => {
		const dir = tmp();
		const script = "scripts/manual/18-make-verify-copy.sh";
		const built = bash('/bin/bash "$1" --app "$2"', dir, [
			join(root, script),
			join(dir, "zig-out/YEN.app"),
		]);
		expect(built.status).toBe(1);
		expect(built.output).toContain("no built app at");

		const app = join(dir, "zig-out/YEN.app");
		mkdirSync(app, { recursive: true });
		const block = `SOURCE_APP="$1"\n${lines(script, 'ENTITLEMENTS="$(cd', "}")}\necho passed`;
		const gone = bash(block, dir, [app]);
		expect(gone.status).toBe(1);
		expect(gone.output).toContain("release entitlements not found");
		put(join(dir, "macos/YEN.entitlements"), "x");
		expect(bash(block, dir, [app]).output).toBe("passed\n");
	});

	test("the theme catalog sync needs one of the two theme folders", () => {
		const file = "scripts/manual/26-sync-theme-catalog.sh";
		const all = readFileSync(join(root, file), "utf8").split("\n");
		const at = all.findIndex((l) => l.includes('! -d "$BUNDLED_THEMES_DIR"'));
		const end = all.findIndex((l, i) => i > at && l === "fi");
		const block = `BUNDLED_THEMES_DIR="$1/a"\nBUNDLED_THEMES_DIR_FALLBACK="$1/b"\n${all.slice(at, end + 1).join("\n")}\necho passed`;
		const dir = tmp();
		expect(bash(block, dir, [dir]).status).toBe(1);
		mkdirSync(join(dir, "b"));
		expect(bash(block, dir, [dir]).output).toBe("passed\n");
	});
});

describe("the generators", () => {
	const reference = JSON.parse(
		readFileSync(join(root, "rebuild/reference.json"), "utf8"),
	) as { app: { commit: string }; engine: { commit: string } };

	/** A tree with the scripts and the named data files, and no generated tree. */
	function bare(files: string[]): string {
		const dir = tmp();
		for (const folder of ["scripts/rebuild", "scripts/lib"])
			cpSync(join(root, folder), join(dir, folder), { recursive: true });
		for (const f of ["package.json", "tsconfig.json", ...files])
			put(join(dir, f), readFileSync(join(root, f), "utf8"));
		return dir;
	}

	const run = (dir: string, args: string[]) => {
		const r = spawnSync(process.execPath, args, {
			cwd: dir,
			encoding: "utf8",
			env: { HOME: tmp(), NODE_ENV: "test", PATH: "/usr/bin:/bin" },
		});
		return { status: r.status, output: `${r.stdout}${r.stderr}` };
	};

	test("the engine surface stops without the generated tree, and the below-floor scan without the reference replay", () => {
		const dir = bare([
			"rebuild/reference.json",
			"yen-terminal/.ghostty-baseline",
		]);
		const surface = run(dir, [
			"scripts/rebuild/30-engine-used-surface.ts",
			"--upstream",
			join(dir, `ghostty-${reference.engine.commit}`),
		]);
		expect(surface.status).not.toBe(0);
		expect(surface.output).toContain("include/yen.h is missing");
		const floor = run(dir, ["scripts/rebuild/61-below-floor.ts", "--check"]);
		expect(floor.status).not.toBe(0);
		// The scan reads the reference replay, never the live tree; with no cache
		// and no engine archive it stops instead of reading anything else.
		expect(floor.output).toContain("reference replay unavailable");
	});

	test("the adapter sources stop without it, and the persisted state without the reference replay", () => {
		const dir = bare([
			"rebuild/reference.json",
			"yen-terminal/.ghostty-baseline",
		]);
		expect(() => buildSources(dir, dir)).toThrow("is missing");
		const saved = { cache: process.env[REPLAY_CACHE_ENV] };
		process.env[REPLAY_CACHE_ENV] = tmp();
		try {
			expect(() => extractReference(dir)).toThrow(
				"reference replay unavailable",
			);
		} finally {
			if (saved.cache === undefined) delete process.env[REPLAY_CACHE_ENV];
			else process.env[REPLAY_CACHE_ENV] = saved.cache;
		}
	});

	test("the root controls stop without the other build's header", () => {
		const dir = tmp();
		const r = run(root, [
			"scripts/rebuild/26-root-compare.ts",
			"--work",
			dir,
			"--name",
			"a",
			"--controls",
			"--vt-header",
			join(dir, "vt.h"),
		]);
		expect(r.status).not.toBe(0);
		expect(r.output).toContain("--vt-header <vt.h> is required");
	});

	test("a defect proof in the generated tree reads the reference replay, never the live tree", () => {
		const proof = DEFECTS.flatMap(
			(d) => d.shown_by as { kind: string; root?: string }[],
		).find((p) => p.kind === "line" && p.root === "mirror");
		if (!proof) throw new Error("no defect cites the generated tree");
		const ctx = proofContext(root);
		type ProofArg = Parameters<typeof checkProof>[1];
		expect(checkProof(ctx, proof as ProofArg)).toBeNull();
		// The live tree gone changes nothing: the proof reads the replay.
		expect(checkProof({ ...ctx, root: tmp() }, proof as ProofArg)).toBeNull();
		// The replay's file gone fails the proof.
		expect(checkProof({ ...ctx, replay: tmp() }, proof as ProofArg)).toContain(
			"is missing from the reference replay",
		);
	});

	test("the tracked host's alias check needs each alias as a symbolic link", () => {
		const tree = join(root, "yen-terminal/ghostty");
		expect(aliasFindings(tree)).toEqual([]);
		const dir = tmp();
		expect(aliasFindings(dir)).toEqual(
			[...ALIASES].map((a) => `${a}: missing from the generated tree`),
		);
		for (const a of ALIASES) put(join(dir, a));
		expect(aliasFindings(dir)).toEqual(
			[...ALIASES].map((a) => `${a}: no longer a symbolic link`),
		);
	});

	test("a missing file is no reference bytes, a drifted source and no package list", () => {
		const dir = tmp();
		expect(replayBytes(dir, "include/yen.h", "0")).toBeNull();
		const rows = readFileSync(
			join(root, "rebuild/rows/source-files.jsonl"),
			"utf8",
		)
			.trim()
			.split("\n")
			.map((l) => JSON.parse(l));
		const corpus = mirrorCorpus(dir, rows);
		expect(corpus.texts).toEqual([]);
		expect(corpus.drifted.length).toBeGreaterThan(100);
		expect(() => packagesOf(dir)).toThrow("the build unpacked no Zig package");
	});
});

describe("the predicate rows", () => {
	/** The rules whose predicates this file runs. */
	const RUN_HERE = [
		"05.feed-signature",
		"10.buildzig-drift",
		"10.claude-md-removed",
		"verify.hooks",
		"manual.applescript-bundle",
		"manual.verify-copy",
		"manual.theme-catalog",
		"rebuild.root-compare-vt-header",
		"rebuild.engine-header",
		"rebuild.42-mirror",
		"rebuild.reference-replay-file",
		"rebuild.rollback-zig-packages",
		"rebuild.trace-replica",
		"rebuild.mirror-corpus",
		"rebuild.tracked-host-alias",
		"04.applescript-sdef",
	];

	test("say executed for each rule this file runs", () => {
		const rules = new Map(RULES.map((r) => [r.id, r.evidence]));
		expect(RUN_HERE.length).toBeGreaterThan(0);
		for (const id of RUN_HERE)
			expect([id, rules.get(id)]).toEqual([id, "executed"]);
	});
});
