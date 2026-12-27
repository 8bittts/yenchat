import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { requireGeneratedPath } from "../scripts/rebuild/lib/generated-tree";
import { brandingTree, runBranding } from "./fixtures/branding-tree";
import { BUNDLE_ID_CASES } from "./fixtures/cli-bundle";
import { payload, readPlan } from "./fixtures/engine-prep-tree";

// What an engine bump can take from YEN without a build error: the effect of a
// patch that was cut again, a call in an upstream app file, a menu item's
// connection and a config key's kind.
// tests/475 proves how the engine preparation applies the changes, and
// tests/692 what the engine update refuses.

setDefaultTimeout(60_000);

const repoRoot = join(import.meta.dir, "..");
const scratch: string[] = [];
afterAll(() => {
	for (const dir of scratch) rmSync(dir, { recursive: true, force: true });
});

/** The text that a patch of the engine plan leaves in its target. */
function result(name: string): string {
	const entry = readPlan()[name];
	if (!entry) throw new Error(`no engine patch ${name}`);
	return Object.keys(entry.edits)
		.map((edit) => payload(edit, "new"))
		.join("\n");
}

/** A Zig string literal for `text`, each byte as `\\xNN`. */
const zigString = (text: string) =>
	`"${[...Buffer.from(text)].map((b) => `\\x${b.toString(16).padStart(2, "0")}`).join("")}"`;

describe("an engine patch keeps its effect", () => {
	// Gate 04 reads the other effects in the prepared engine, below.
	test.each([
		[
			"a pane finds YEN's own commands, and PATH names their folder once",
			"yen-bin-dir",
			[
				'try env.put("YEN_BIN_DIR", bin_dir.?);',
				"if (std.mem.eql(u8, entry, bin_dir.?)) break :yen_path;",
				"try appendEnv(alloc, path, bin_dir.?)",
			],
		],
		[
			"a Debug or verify copy keeps its own support and cache folders",
			"app-support-main-bundle",
			["&.{ base_dir, mainBundleId(), sub_path },"],
		],
		[
			"a persistent pane runs the wrapped command and lends its inner terminal",
			"persistent-session",
			[
				'@import("yen_session.zig").prepare(',
				"            yen_session_command,\n",
				".yen_session_tty = yen_session.tty_file,",
				".yen_inner_tty_file = self.subprocess.yen_session_tty,",
			],
		],
		[
			"write_screen_file leaves the Scratchpad its Command+Shift+J",
			"write-screen-file-remap",
			[
				".{ .key = .{ .unicode = 'u' }, .mods = inputpkg.ctrlOrSuper(.{ .shift = true }) },",
				".{ .key = .{ .unicode = 'u' }, .mods = inputpkg.ctrlOrSuper(.{ .shift = true, .alt = true }) },",
			],
		],
	])("%s", (_, patch, lines) => {
		const text = result(patch);
		for (const line of lines) expect(text).toContain(line);
	});

	test("the engine and the CLI take the same bundle identifiers as folder names", () => {
		const source = result("app-support-main-bundle");
		const rule = /^fn usableBundleId\([\s\S]*?\n\}\n/m.exec(source)?.[0];
		expect(rule).toBeDefined();
		const dir = mkdtempSync(join(tmpdir(), "yen-bundle-id-"));
		scratch.push(dir);
		const cases = (ids: readonly string[], expected: string) =>
			`for ([_][]const u8{ ${ids.map(zigString).join(", ")} }) |id| try std.testing.expectEqualStrings(${expected}, usableBundleId(id));`;
		writeFileSync(
			join(dir, "rule.zig"),
			`const std = @import("std");
const build_config = struct { const bundle_id = "com.yenchat.yen"; };
${rule}
test "own" { ${cases(BUNDLE_ID_CASES.own, "id")} }
test "fallback" { ${cases(BUNDLE_ID_CASES.fallback, "build_config.bundle_id")} }
`,
		);
		const zig = spawnSync("zig", ["test", "rule.zig"], {
			cwd: dir,
			encoding: "utf8",
		});
		if (zig.error) {
			expect(
				process.env.YEN_ALLOW_MISSING_ZIG,
				"zig not found; install the pinned toolchain",
			).toBe("1");
			return;
		}
		expect(zig.stderr).toContain("All 2 tests passed.");
		expect(zig.status).toBe(0);
	});
});

describe("gate 04 refuses an engine that lost a YEN change", () => {
	const config = "ghostty/src/config/Config.zig";
	const surface = "ghostty/src/Surface.zig";
	const root = brandingTree(repoRoot);
	scratch.push(root);
	test.each([
		[
			"undo-timeout can be unset, which the app reads as 0 ms",
			config,
			'@"undo-timeout": Duration = .{ .duration = 5 },',
			'@"undo-timeout": ?Duration = null,',
			"undo-timeout is no longer a non-optional Duration",
		],
		[
			"copy-on-select leaves the system clipboard alone",
			config,
			".macos => .both",
			".macos => .primary",
			"copy-on-select = true not patched to both on macOS",
		],
		[
			"Shift+Enter sends a plain return",
			config,
			".mods = .{ .shift = true }",
			".mods = .{}",
			"Shift+Enter keybind not injected",
		],
		[
			"AppleScript is off by default",
			config,
			'@"macos-applescript": bool = true',
			'@"macos-applescript": bool = false',
			"macos-applescript default drifted from true",
		],
		[
			"a right click selects the word below it",
			surface,
			"return false;",
			"self.setSelection(word); return false;",
			"right-click context-menu selection guard missing",
		],
		[
			"the CLI help lists internal actions",
			"ghostty/src/cli/help.zig",
			"action.shouldShowInHelp()",
			"true",
			"CLI help is not filtering by action policy",
		],
	])("%s", (_, path, from, to, issue) => {
		const at = join(root, "yen-terminal", path);
		const before = readFileSync(at, "utf8");
		expect(before).toContain(from);
		writeFileSync(at, before.replaceAll(from, to));
		const run = runBranding(root);
		writeFileSync(at, before);
		expect(run.out).toContain(issue);
		expect(run.status).not.toBe(0);
	});
});

test("the upstream app files that YEN keeps still call its sessions", () => {
	const host = (path: string) =>
		readFileSync(
			join(repoRoot, "yen-app/inherited/macos/Sources", path),
			"utf8",
		);
	// The identifier and the session command must be in the configuration
	// before the engine reads it.
	const pane = host("YEN/Surface View/SurfaceView_AppKit.swift");
	const steps = [
		"surface_cfg.setRouteEnvironmentID(self.id)",
		"PersistentSessions.prepare(&surface_cfg, paneID: self.id)",
		"YEN.PaneFactory(app: app).open(surface_cfg, in: self)",
	].map((step) => pane.indexOf(step));
	expect(Math.min(...steps)).toBeGreaterThan(0);
	expect(steps).toEqual(steps.toSorted((a, b) => a - b));
	// Only the factory opens an engine pane, and it passes on what it got.
	const sources = [
		"yen-app/inherited/macos/Sources",
		"yen-terminal/overlays/macos/Sources",
	].flatMap((root) =>
		readdirSync(join(repoRoot, root), { recursive: true, encoding: "utf8" })
			.filter((path) => path.endsWith(".swift"))
			.map((path) => join(root, path)),
	);
	const opens = sources.flatMap((path) =>
		readFileSync(join(repoRoot, path), "utf8")
			.split("\n")
			.filter((line) => line.includes("yen_surface_new("))
			.map((line) => `${path}: ${line.trim()}`),
	);
	expect(opens).toEqual([
		"yen-terminal/overlays/macos/Sources/YEN/EngineBoundary.swift: return config.withCValue(view: view) { yen_surface_new(app, &$0) }.map(EngineSurface.init(cSurface:))",
	]);
	const controller = host("Features/Terminal/BaseTerminalController.swift");
	for (const call of [
		"PersistentSessions.paneLeftTree(surfaceView.id, clientEnded: surfaceView.processExited, undoExpiration: undoExpiration)",
		"PersistentSessions.panesLeftClosingWindow(surfaceTree.map { ($0.id, $0.processExited) }, undoExpiration: undoExpiration)",
	])
		expect(controller).toContain(call);
});

// A menu item with no connection is dimmed or does nothing, and no build fails.
describe("the main menu", () => {
	const app = "yen-terminal/overlays/macos/Sources/App";
	const xib = readFileSync(join(repoRoot, app, "MainMenu.xib"), "utf8");
	const all = (text: string, pattern: RegExp) =>
		[...text.matchAll(pattern)].map((m) => m[1] ?? "").sort();

	test("connects each outlet that AppDelegate declares, once", () => {
		const declared = all(
			readFileSync(join(repoRoot, app, "AppDelegate.swift"), "utf8"),
			/@IBOutlet\s+(?:private\s+)?var\s+(menu\w+)/g,
		);
		expect(declared.length).toBeGreaterThan(50);
		expect(all(xib, /<outlet property="(menu\w+)"/g)).toEqual(declared);
	});

	test("sends only actions that the app or AppKit declares", () => {
		const source = [
			"yen-terminal/overlays/macos/Sources",
			"yen-app/inherited/macos/Sources",
		]
			.flatMap((root) =>
				(
					readdirSync(join(repoRoot, root), { recursive: true }) as string[]
				).map((path) => join(repoRoot, root, path)),
			)
			.filter((path) => path.endsWith(".swift"))
			.map((path) => readFileSync(path, "utf8"))
			.join("\n");
		const methods = new Set(
			all(source, /@(?:IBAction|objc)\b[^\n]*\s+[^\n]*?\bfunc (\w+)\(/g),
		);
		const actions = new Set(all(xib, /<action selector="(\w+):"/g));
		expect(actions.size).toBeGreaterThan(50);
		expect([...actions].filter((name) => !methods.has(name))).toEqual([
			"hide",
			"hideOtherApplications",
			"performMiniaturize",
			"performZoom",
			"terminate",
			"unhideAllApplications",
		]);
	});
});

describe("ManagedConfigDocument.repeatableKeys", () => {
	function collectRepeatableConfigKeys(schema: string): Set<string> {
		const keys = new Set<string>();
		for (const match of schema.matchAll(
			/^(?:@"([a-z0-9-]+)"|([a-z0-9_]+)):\s*Repeatable[A-Za-z]*\s*=/gm,
		)) {
			const key = match[1] ?? match[2];
			if (key) keys.add(key);
		}
		return keys;
	}

	function addDocumentedRepeatableConfigKeys(
		keys: Set<string>,
		schema: string,
	): void {
		const declarationPattern =
			/^(?:@"([a-z0-9-]+)"|([a-z0-9_]+)):\s*[A-Za-z][A-Za-z0-9_.]*\s*=/;
		const lines = schema.split("\n");
		for (let index = 0; index < lines.length; index += 1) {
			if (!/This configuration can be repeated/i.test(lines[index] ?? ""))
				continue;
			const candidates = lines.slice(index + 1, index + 40);
			const declaration = candidates
				.map((line) => declarationPattern.exec(line ?? ""))
				.find((match) => match !== null);
			const key = declaration?.[1] ?? declaration?.[2];
			if (key) keys.add(key);
		}
	}

	function extractManagedRepeatableKeys(documentSource: string): Set<string> {
		const body =
			documentSource.match(
				/static let repeatableKeys: Set<String> = \[([\s\S]*?)\]/,
			)?.[1] ?? "";
		return new Set(
			[...body.matchAll(/^\s*"([^"]+)",\s*$/gm)]
				.map((match) => match[1])
				.filter((key): key is string => key !== undefined),
		);
	}

	test("lists every engine key that can stand more than once", () => {
		// `merged()` keeps one line of any other key, so a Settings write would
		// delete the user's further `palette` or `env` lines.
		const configZig = join(
			repoRoot,
			"yen-terminal/ghostty/src/config/Config.zig",
		);
		if (
			!requireGeneratedPath(
				configZig,
				"the repeatable config key check",
				"run scripts/10-update-ghostty.sh",
			)
		)
			return;

		const schema = readFileSync(configZig, "utf8");
		const repeatable = collectRepeatableConfigKeys(schema);
		addDocumentedRepeatableConfigKeys(repeatable, schema);
		// One key that each of the 2 readers alone finds.
		expect(repeatable).toContain("config-file");
		expect(repeatable).toContain("key-remap");
		expect(repeatable.size).toBeGreaterThanOrEqual(15);
		// These 2 have a type of their own and other words in their comment.
		repeatable.add("palette").add("keybind");

		const declared = extractManagedRepeatableKeys(
			readFileSync(
				join(
					repoRoot,
					"yen-terminal/overlays/macos/Sources/Features/Settings/ManagedConfigDocument.swift",
				),
				"utf8",
			),
		);
		expect([...repeatable].filter((key) => !declared.has(key))).toEqual([]);
	});
});
