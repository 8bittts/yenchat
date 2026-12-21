import { describe, expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { applyDiff, gitBlobId } from "../scripts/rebuild/lib/tracked-diff";

// Version 2.000 has no browser inside the terminal: a link opens in the user's
// default browser. These are the native contracts of that removal, read from
// the sources because nothing compiles here: no native source names a browser
// preview type, the `yen web` listener, a browser link setting or the reply
// files; the engine patch plan carries no browser link patch and no focus
// deferral that only the browser window needed; the run lists name no browser
// suite; and the reference pipeline deletes the stale copies.

const repoRoot = process.cwd();
const overlays = join(repoRoot, "yen-terminal/overlays");
const macos = join(overlays, "macos");
const patchesDir = join(repoRoot, "scripts/lib/patches");

/** Every overlay file the removal deletes, as a path under `yen-terminal/overlays/`. */
const REMOVED_FILES = [
	...[
		"BrowserCommandService",
		"BrowserSplitController",
		"BrowserSplitPane",
		"TerminalBrowserLinkRouter",
		"WebPreviewCommands",
		"WebPreviewController",
		"WebPreviewModel",
		"WebPreviewRepresentable",
		"WebPreviewToolbar",
		"WebPreviewURLPolicy",
		"WebPreviewView",
	].map((name) => `macos/Sources/Features/WebPreview/${name}.swift`),
	...[
		"BrowserSplitWindowTests",
		"BrowserTestSupport",
		"WebPreviewCommandTests",
		"WebPreviewModelTests",
		"WebPreviewRepresentableTests",
		"WebPreviewURLPolicyTests",
	].map((name) => `macos/Tests/Browser/${name}.swift`),
];

/** The engine patch files the removal deletes. */
const REMOVED_PATCH_FILES = [
	"ghostty-app-terminal-browser-link.old",
	"ghostty-app-terminal-browser-link.new",
	"ghostty-app-osc8-terminal-browser-link.old",
	"ghostty-app-osc8-terminal-browser-link.new",
	"terminal-resign-key-focus.old",
	"terminal-resign-key-focus.new",
];

/** Text no native source may hold once the browser is gone. */
const FORBIDDEN_TEXT: [RegExp, string][] = [
	[/\bWebPreview[A-Za-z]*/, "a browser preview type"],
	[
		/\b(?:BrowserCommandService|BrowserCommandSurface|BrowserSurfaceTarget|BrowserSplitController|BrowserSplitPane|BrowserSplitHeader|TerminalBrowserLinkRouter)\b/,
		"a browser command, split or link router type",
	],
	[/com\.yenchat\.yen\.webCommand|\byenWebCommand\b/, "the `yen web` listener"],
	[/\bwebCommand\b/, "the `yen web` notification identifier"],
	[/yen-web-command/, "a `yen web` reply file"],
	[/com\.yenchat\.yen\.browser\./, "a browser defaults key"],
	[
		/\b(?:NativeBrowserPreferences|browserTerminalLinkCaptureEnabled|browserSplitEnabled|browserSplitVisible)\b/,
		"a browser link setting",
	],
	[/Open Links in YEN|Open the Browser in a Split/, "a browser link row"],
	[
		/"browser:open|\bbrowser(?:Split)?ActionDescriptor/,
		"a browser palette action",
	],
	[/import WebKit|\bWKWebView\b/, "WebKit"],
];

/** Every text file under `dir`, keyed by its repository path. */
function textFiles(dir: string): Record<string, string> {
	const out: Record<string, string> = {};
	if (!existsSync(dir)) return out;
	for (const entry of readdirSync(dir, { withFileTypes: true })) {
		const full = join(dir, entry.name);
		if (entry.isDirectory()) Object.assign(out, textFiles(full));
		else if (entry.isFile()) {
			const data = readFileSync(full);
			if (data.includes(0)) continue;
			out[full.slice(repoRoot.length + 1)] = data.toString("utf8");
		}
	}
	return out;
}

function read(rel: string): string {
	return readFileSync(join(repoRoot, rel), "utf8");
}

function retiredPaths(group: string): string[] {
	return read("scripts/lib/overlay-data/retired-paths.tsv")
		.trim()
		.split("\n")
		.map((row) => row.split("\t"))
		.filter(([g]) => g === group)
		.map(([, path]) => path ?? "");
}

/** The pinned upstream blob of an inherited copy in the tracked host. */
function pinnedUpstreamBlob(path: string): string {
	const row = read("rebuild/rows/host-inherited.jsonl")
		.trim()
		.split("\n")
		.map((line) => JSON.parse(line) as { path: string; upstream_blob: string })
		.find((r) => r.path === path);
	expect(row, `${path} has a host-inherited row`).toBeDefined();
	return row?.upstream_blob ?? "";
}

describe("native browser removal", () => {
	const sources = {
		...textFiles(overlays),
		...textFiles(join(repoRoot, "yen-app")),
		...textFiles(join(repoRoot, "yen-vt")),
	};

	test("the scan has a file set and a pattern list", () => {
		expect(Object.keys(sources).length).toBeGreaterThan(500);
		expect(REMOVED_FILES.length).toBe(17);
		expect(FORBIDDEN_TEXT.length).toBeGreaterThan(5);
	});

	test("no overlay, tracked host or VT source names the browser, its listener or its settings", () => {
		const hits: string[] = [];
		for (const [path, text] of Object.entries(sources)) {
			text.split("\n").forEach((line, index) => {
				for (const [pattern, label] of FORBIDDEN_TEXT) {
					if (pattern.test(line)) hits.push(`${path}:${index + 1} ${label}`);
				}
			});
		}
		expect(hits).toEqual([]);
	});

	test("every removed overlay file is gone and both browser folders do not exist", () => {
		expect(
			REMOVED_FILES.filter((rel) => existsSync(join(overlays, rel))),
		).toEqual([]);
		expect(existsSync(join(macos, "Sources/Features/WebPreview"))).toBe(false);
		expect(existsSync(join(macos, "Tests/Browser"))).toBe(false);
	});

	test("the patch plan names no browser link patch and no browser-only focus deferral", () => {
		const planText = read("scripts/lib/overlay-patch-plan.json");
		const plan = JSON.parse(planText) as Record<string, unknown>;
		expect(Object.keys(plan).length).toBeGreaterThan(50);
		expect(
			Object.keys(plan).filter(
				(id) =>
					id.includes("terminal-browser-link") ||
					id.includes("windowdidresignkey-focus-deferral"),
			),
		).toEqual([]);
		expect(planText).not.toContain("TerminalBrowserLinkRouter");
		expect(planText).not.toContain("terminal-resign-key-focus");
		const phase = read("scripts/lib/overlay-phases/07-patches.sh");
		expect(phase).not.toMatch(/terminal-browser-link|focus-deferral/);
		expect(
			REMOVED_PATCH_FILES.filter((name) => existsSync(join(patchesDir, name))),
		).toEqual([]);
	});

	test("a terminal link opens with the default application in the tracked host", () => {
		const app = read("yen-app/inherited/macos/Sources/YEN/Ghostty.App.swift");
		const openURL = app.slice(
			app.indexOf("private static func openURL("),
			app.indexOf("private static func openUntrustedURL("),
		);
		expect(openURL).toContain("if action.kind == .osc8 {");
		expect(openURL).toMatch(
			/if action\.kind == \.osc8 \{\n\s+return openUntrustedURL\(action\.url\)\n\s+\}/,
		);
		expect(openURL).toMatch(
			/\n\s+\/\/ Open with the default application for the URL\n\s+NSWorkspace\.shared\.open\(url\)\n\s+return true\n\s+\}\s*$/,
		);
	});

	test("a window that resigns key syncs surface focus at once, as upstream does", () => {
		const controller = read(
			"yen-app/inherited/macos/Sources/Features/Terminal/BaseTerminalController.swift",
		);
		const start = controller.indexOf("func windowDidResignKey(");
		expect(start).toBeGreaterThan(0);
		const body = controller.slice(start, controller.indexOf("\n    }", start));
		expect(body).toContain("self.syncFocusToSurfaceTree()");
		expect(body).not.toContain("DispatchQueue.main.async");
	});

	test("each edited inherited copy still reverses to its pinned upstream blob", () => {
		for (const [path, upstreamPath] of [
			["macos/Sources/YEN/Ghostty.App.swift", "Ghostty.App.swift"],
			[
				"macos/Sources/Features/Terminal/BaseTerminalController.swift",
				"BaseTerminalController.swift",
			],
		] as const) {
			const copy = read(`yen-app/inherited/${path}`);
			const diff = read(`yen-app/derivations/${path}.diff`);
			const upstream = applyDiff(copy, diff, true);
			expect(gitBlobId(Buffer.from(upstream, "utf8")), upstreamPath).toBe(
				pinnedUpstreamBlob(path),
			);
		}
	});

	test("no run list names a browser suite and the smoke script has no browser lane", () => {
		const smoke = read("scripts/native/01-macos-smoke.sh");
		const slice = read("scripts/lib/component-xcode-regression.sh");
		for (const [name, text] of [
			["01-macos-smoke.sh", smoke],
			["component-xcode-regression.sh", slice],
		] as const) {
			expect(text, name).not.toMatch(
				/WebPreview|BrowserSplitWindowTests|BrowserTestSupport/,
			);
		}
		expect(smoke).not.toMatch(/--browser|browser-live|yen web/);
		// The browser lane was the only one that ran the tab sidebar preference suite.
		expect(smoke).toContain(
			"-only-testing:YENTests/TabSidebarPreferencesTests",
		);
	});

	test("the reference pipeline deletes the stale copy of every removed overlay file", () => {
		expect(retiredPaths("web-preview").sort()).toEqual(
			REMOVED_FILES.map((rel) => `ghostty/${rel}`).sort(),
		);
		expect(read("scripts/lib/overlay-phases/06-copy.sh")).toMatch(
			/^remove_overlay_retired_files web-preview$/m,
		);
	});
});
