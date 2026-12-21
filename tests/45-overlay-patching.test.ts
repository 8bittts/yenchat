import { describe, expect, test } from "bun:test";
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
import { join } from "node:path";
import { requireGeneratedPath } from "../scripts/rebuild/lib/generated-tree";
import { BUNDLE_ID_CASES } from "./fixtures/cli-bundle";
import { payload, readPlan } from "./fixtures/engine-prep-tree";

// What YEN's changes to the engine do, what the vendor update refuses, and the
// app contracts that an upstream change can break without a build error.
// tests/475 proves how the engine preparation applies the changes.

const repoRoot = process.cwd();

/** A Zig string literal for `text`: bytes outside printable ASCII as `\xNN`. */
function zigString(text: string): string {
	const body = [...Buffer.from(text, "utf8")]
		.map((b) =>
			b === 0x0a
				? "\\n"
				: b >= 0x20 && b < 0x7f && b !== 0x22 && b !== 0x5c
					? String.fromCharCode(b)
					: `\\x${b.toString(16).padStart(2, "0")}`,
		)
		.join("");
	return `"${body}"`;
}

function withTempDir<T>(runInDir: (dir: string) => T): T {
	const dir = mkdtempSync(join(tmpdir(), "yen-overlay-test-"));
	try {
		return runInDir(dir);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
}

/** The text that a patch of the engine plan leaves in its target. */
function result(name: string): string {
	const entry = readPlan()[name];
	if (!entry) throw new Error(`no engine patch ${name}`);
	return Object.keys(entry.edits)
		.map((edit) => payload(edit, "new"))
		.join("\n");
}

const target = (name: string) => readPlan()[name]?.target;

describe("what the engine patches do", () => {
	test("a pane's environment puts YEN's own commands on PATH once", () => {
		const text = result("yen-bin-dir");
		for (const line of [
			'try env.put("YEN_BIN_DIR", bin_dir.?);',
			"if (std.mem.eql(u8, entry, bin_dir.?)) break :yen_path;",
			"try appendEnv(alloc, path, bin_dir.?)",
			'            try env.put("PATH", bin_dir.?);',
		])
			expect(text).toContain(line);
	});

	test("links in the engine's text point at YEN's repository", () => {
		for (const [name, url] of [
			["version-commit-link", "https://github.com/8bittts/yenchat/commit/"],
			["action-docs-link", "https://github.com/8bittts/yenchat/"],
			["vim-maintainer-link", "https://github.com/8bittts/yenchat"],
			[
				"bash-completion-link",
				"https://github.com/8bittts/yenchat/discussions",
			],
		] as const) {
			expect(result(name), name).toContain(url);
			expect(result(name), name).not.toContain("ghostty-org");
		}
	});

	test("the CLI help and actions follow YEN's action policy", () => {
		expect(result("cli-help-action-policy")).toContain(
			"action.shouldShowInHelp()",
		);
		expect(result("cli-help-action-policy")).toContain(
			"YEN_CLI_SUPPORT_ACTIONS=1",
		);
		const policy = result("cli-action-policy");
		for (const text of [
			'const build_config = @import("../build_config.zig");',
			"pub const ActionTier = enum",
			"pub fn isAllowed(self: Action) bool",
			"support-only and hidden by default",
		])
			expect(policy).toContain(text);
	});

	test("the engine's folders follow the main bundle", () => {
		// BDF-app.copies-share-release-folder: +edit-config, +list-themes and the
		// Caches folder join the folder of the bundle the engine runs from.
		expect(target("app-support-main-bundle")).toBe("src/os/macos.zig");
		const text = result("app-support-main-bundle");
		expect(text).toContain("&.{ base_dir, mainBundleId(), sub_path },");
		expect(text).not.toContain("build_config.bundle_id, sub_path");
		expect(text).toContain('objc.sel("mainBundle")');
		expect(text).toContain('"bundleIdentifier"');
		expect(text).toContain('test "commonDir joins the main bundle identifier"');
		// The engine keeps only a plain identifier, by the same cases the
		// CLI's tests use (tests/258), each in the engine's own Zig test.
		expect(text).toContain("return usableBundleId(std.mem.sliceTo(c_str, 0));");
		const [kept, dropped] = text
			.slice(
				text.indexOf('test "usableBundleId keeps only a plain identifier"'),
			)
			.split("\n")
			.filter((line) => line.includes("[_][]const u8{"));
		for (const [line, ids] of [
			[kept, BUNDLE_ID_CASES.own],
			[dropped, BUNDLE_ID_CASES.fallback],
		] as const)
			expect(line).toBe(
				`    for ([_][]const u8{ ${ids.map(zigString).join(", ")} }) |id| {`,
			);
	});

	test("a persistent session wraps the command and lends its inner terminal", () => {
		expect(target("persistent-session")).toBe("src/termio/Exec.zig");
		const text = result("persistent-session");
		for (const line of [
			'@import("yen_session.zig").prepare(',
			"const yen_session_command = yen_session.command;",
			"            yen_session_command,\n",
			".yen_session_tty = yen_session.tty_file,",
			".yen_inner_tty_file = self.subprocess.yen_session_tty,",
			".master = yen_inner_fd orelse exec.read_thread_fd,",
		])
			expect(text).toContain(line);
		expect(text).not.toContain("wrapFromEnv(");
		// execCommand receives the wrapped command, not the raw shell command.
		expect(text).not.toContain(
			"            shell_command,\n            internal_os.passwd",
		);
	});

	test("copy-on-select means both clipboards on macOS and keeps upstream's Linux value", () => {
		const text = result("copy-on-select-default");
		expect(target("copy-on-select-default")).toBe("src/config/Config.zig");
		// No arm sends macOS to the private selection pasteboard alone: the
		// default and its test, and the handler of `true` and its test.
		expect(text).not.toContain(".macos => .primary");
		expect(text).not.toMatch(/\.linux, (\.freebsd, )?\.macos/);
		expect(text.split(".macos => .both,").length - 1).toBe(4);
		expect(text.split(".linux, .freebsd => .primary,").length - 1).toBe(2);
		expect(text).toContain("`both` on macOS");
		expect(text).not.toContain("FreeBSD, and macOS");
	});

	test("the shipping gate checks the copy-on-select value in the built app", () => {
		expect(
			readFileSync(join(repoRoot, "scripts/04-verify-branding.sh"), "utf8"),
		).toContain("copy-on-select = true not patched to both on macOS");
		const shippingGate = readFileSync(
			join(repoRoot, "scripts/05-detect-failures.sh"),
			"utf8",
		);
		expect(shippingGate).toContain(
			'source "$REPO_ROOT/scripts/lib/copy-on-select-compat.sh"',
		);
		expect(shippingGate).toContain(
			'copy_on_select_compat_check "$MAIN_BINARY"',
		);
	});

	test("Shift+Enter sends a backslash and a return", () => {
		expect(target("default-keybinds")).toBe("src/config/Config.zig");
		const text = result("default-keybinds");
		const key = text.indexOf(
			".{ .key = .{ .physical = .enter }, .mods = .{ .shift = true } },",
		);
		expect(key).toBeGreaterThan(0);
		expect(text.slice(key, key + 200)).toContain(
			String.raw`.{ .text = "\\x0d" },`,
		);
	});

	test("write_screen_file uses U, away from the Scratchpad's J", () => {
		const text = result("write-screen-file-remap");
		for (const mods of [
			".mods = .{ .shift = true, .ctrl = true, .super = true } },",
			".mods = inputpkg.ctrlOrSuper(.{ .shift = true }) },",
			".mods = inputpkg.ctrlOrSuper(.{ .shift = true, .alt = true }) },",
		])
			expect(text).toContain(`.{ .key = .{ .unicode = 'u' }, ${mods}`);
		expect(text).not.toContain("'j'");
	});

	test("a right click keeps the selection", () => {
		const text = result("right-click-context-select");
		expect(text).toContain(
			"Preserve the current selection state on right-click and",
		);
		expect(text).not.toContain("selectWord");
		expect(
			readFileSync(
				join(repoRoot, ".agents/skills/update-yen/references/vendor-audit.md"),
				"utf8",
			),
		).toContain("Preserve the current selection state on right-click and");
	});
});

describe("the host's own copies of upstream app files", () => {
	const host = (rel: string) =>
		readFileSync(
			join(repoRoot, "yen-app/inherited/macos/Sources", rel),
			"utf8",
		);

	test("a pane is routed and prepared before its surface exists, and closed after", () => {
		expect(host("YEN/Surface View/SurfaceView.swift")).toContain(
			'static let surfaceRouteEnvironmentKey = "YEN_SURFACE_ID"',
		);
		const pane = host("YEN/Surface View/SurfaceView_AppKit.swift");
		const route = pane.indexOf("setRouteEnvironmentID(self.id)");
		const prepare = pane.indexOf(
			"PersistentSessions.prepare(&surface_cfg, paneID: self.id)",
		);
		expect(route).toBeGreaterThan(0);
		expect(prepare).toBeGreaterThan(route);
		expect(pane.indexOf("surface_cfg.withCValue")).toBeGreaterThan(prepare);
		expect(pane).toContain("PersistentSessions.paneDidClose(self.id)");
	});

	test("a closed pane or window releases its sessions after the undo time", () => {
		const controller = host("Features/Terminal/BaseTerminalController.swift");
		for (const line of [
			"PersistentSessions.paneLeftTree(surfaceView.id, undoExpiration: undoExpiration)",
			"PersistentSessions.panesLeftClosingWindow(surfaceTree.map(\\.id), undoExpiration: undoExpiration)",
			"closingUndo?.removeAllActions(withTarget: self)",
			"NSApp.invalidateRestorableState()",
			"window?.invalidateRestorableState()",
		])
			expect(controller).toContain(line);
	});

	test("Quick Terminal keeps vendor-native sizing and animation geometry", () => {
		const quickTerminalOverlayRoot = join(
			repoRoot,
			"yen-terminal/overlays/macos/Sources/Features/QuickTerminal",
		);
		expect(
			existsSync(join(quickTerminalOverlayRoot, "QuickTerminalPosition.swift")),
		).toBe(false);
		expect(
			existsSync(
				join(quickTerminalOverlayRoot, "QuickTerminalScreenStateCache.swift"),
			),
		).toBe(false);
		const windowOverlay = readFileSync(
			join(quickTerminalOverlayRoot, "QuickTerminalWindow.swift"),
			"utf8",
		);
		expect(windowOverlay).not.toContain("prepareNextFrameAnchor");
		expect(windowOverlay).not.toContain("override func orderOut");
		expect(windowOverlay).toContain("styleMask.remove(.titled)");
		expect(windowOverlay).toContain("applyTerminalFacingCorners");

		const sharedMotion = readFileSync(
			join(
				repoRoot,
				"yen-terminal/overlays/macos/Sources/Features/SlidingPanel/SlidingUtilityPanel.swift",
			),
			"utf8",
		);
		expect(sharedMotion).toContain("static func transition(");
		expect(sharedMotion).not.toContain("static func runSlide(");
		expect(
			sharedMotion.match(/NSAnimationContext\.runAnimationGroup/g),
		).toHaveLength(1);
		// Single ease-in timing for BOTH enter and exit (vendor Quick Terminal).
		expect(sharedMotion).toContain("case .entering, .exiting:");
		expect(sharedMotion).toContain("CAMediaTimingFunction(name: .easeIn)");
		expect(sharedMotion).not.toContain("easeOut");
		expect(sharedMotion).not.toContain("easeInEaseOut");
		expect(sharedMotion).toContain(
			"reduceMotion ? 0 : max(0, configuredDuration)",
		);
		expect(sharedMotion).toContain("static func currentAnimationDuration(");
		expect(sharedMotion).toContain(".quickTerminalAnimationDuration");
		expect(sharedMotion).toContain(
			"defaultAnimationDuration: TimeInterval = 0.2",
		);
		// Panels no longer move their window frames; the frame-parking helper is gone.
		expect(sharedMotion).not.toContain("prepareForSlideIn");

		// One edge-reveal for every in-window surface: a clip that parks content one
		// full extent past its edge at alpha 0 and slides it inside the shared envelope.
		const edgeReveal = readFileSync(
			join(
				repoRoot,
				"yen-terminal/overlays/macos/Sources/Features/SlidingPanel/EdgeRevealView.swift",
			),
			"utf8",
		);
		expect(edgeReveal).toContain("final class EdgeRevealView: NSView");
		expect(edgeReveal).toContain("layer?.masksToBounds = true");
		expect(edgeReveal).toContain("override func makeBackingLayer() -> CALayer");
		expect(edgeReveal).toContain(
			"var parkedOffset: CGFloat { edge == .trailing ? extent : -extent }",
		);
		expect(edgeReveal).toContain("SlidingUtilityPanel.transition(");
		expect(edgeReveal).not.toContain("NSAnimationContext");
		expect(edgeReveal).toContain(
			"self.animator().alphaValue = entering ? 1 : 0",
		);
		expect(edgeReveal).toContain("root.animator().layoutSubtreeIfNeeded()");
		// Rest frames are placed without animation, flush inside the window.
		expect(edgeReveal).toContain("panel.setFrame(frame, display: true)");
		expect(edgeReveal).toContain("window.contentLayoutRect");

		const controllerOverlaySources = [
			"Features/Terminal/TerminalViewContainer.swift",
			"Features/TabSidebar/TabSidebarController.swift",
			"Features/Scratchpad/ScratchpadController.swift",
		].map((relativePath) =>
			readFileSync(
				join(repoRoot, "yen-terminal/overlays/macos/Sources", relativePath),
				"utf8",
			),
		);
		const trayControllersJoined = controllerOverlaySources.join("\n");
		// Controllers must not own a second animation context; only SlidingUtilityPanel does.
		expect(trayControllersJoined).not.toContain(
			"NSAnimationContext.runAnimationGroup",
		);
		expect(trayControllersJoined).not.toContain(
			"NSAnimationContext.beginGrouping",
		);
		expect(trayControllersJoined).not.toContain("context.timingFunction");
		expect(controllerOverlaySources[1]).toContain(
			"SlidingUtilityPanel.currentAnimationDuration()",
		);
		expect(controllerOverlaySources[1]).toContain(
			"EdgeRevealView(edge: .leading)",
		);
		expect(controllerOverlaySources[1]).toMatch(
			/positionPanel\(panel, relativeTo: terminalWindow\)\s*revealView\?\.park\(\)\s*panel\.orderFront\(nil\)\s*revealView\?\.slide\(\.entering/,
		);
		expect(controllerOverlaySources[1]).toContain(
			"reveal.slide(\n            .exiting",
		);
		expect(controllerOverlaySources[1]).not.toMatch(
			/completion:\s*\{\s*\[weak self\] in\s*Task\s*\{\s*@MainActor/,
		);
		expect(controllerOverlaySources[1]).toMatch(
			/\.exiting[\s\S]*?completion:\s*\{\s*\[weak self\] in\s*guard let self else \{ return \}\s*guard self\.visible == false else \{ return \}\s*self\.panel\?\.orderOut\(nil\)/,
		);
		expect(controllerOverlaySources[1]).toContain(
			"EdgeRevealPanelGeometry.place(",
		);
		// A window shadow is computed once and would outline the full panel before
		// the sliding content arrives, so the fixed-frame panels carry none.
		for (const relativePath of ["Features/TabSidebar/TabSidebarPanel.swift"]) {
			const panelSource = readFileSync(
				join(repoRoot, "yen-terminal/overlays/macos/Sources", relativePath),
				"utf8",
			);
			expect(panelSource).toMatch(/hasShadow = false/);
		}

		const floatingPanelSources = [
			"Features/TabSidebar/TabSidebarPanel.swift",
			"Features/QuickTerminal/QuickTerminalWindow.swift",
		].map((relativePath) =>
			readFileSync(
				join(repoRoot, "yen-terminal/overlays/macos/Sources", relativePath),
				"utf8",
			),
		);
		for (const panelSource of floatingPanelSources) {
			expect(panelSource).toContain("animationBehavior = .none");
		}

		// The host's Quick Terminal slides with the shared runner, not with its own
		// animation context.
		const quickTerminal = readFileSync(
			join(
				repoRoot,
				"yen-app/inherited/macos/Sources/Features/QuickTerminal/QuickTerminalController.swift",
			),
			"utf8",
		);
		expect(quickTerminal).toMatch(
			/SlidingUtilityPanel\.transition\(\s*\.entering/,
		);
		expect(quickTerminal).toMatch(
			/SlidingUtilityPanel\.transition\(\s*\.exiting/,
		);
		expect(quickTerminal).not.toContain("NSAnimationContext.runAnimationGroup");
		for (const retired of [
			"windowAnchoredFrameSize",
			"frameBounds(for:",
			"hasFrameAnchor",
			"YENGeometryClamp.sanitize",
		])
			expect(quickTerminal, retired).not.toContain(retired);
	});

	test("the branding gate fails when undo-timeout stops being a non-optional Duration", () => {
		// The app reads undo-timeout with no fallback, so yen_config_get must
		// always write a value for it. An optional field with no value would make it return
		// false and leave the Swift bridge's 0, so check 37c guards the field.
		const source = readFileSync(
			join(repoRoot, "scripts/04-verify-branding.sh"),
			"utf8",
		);
		const check = /# Check 37c:[\s\S]*?\nfi\n/.exec(source)?.[0];
		expect(check, "check 37c in 04-verify-branding.sh").toBeDefined();
		const issuesFor = (configLine: string | null): string =>
			withTempDir((dir) => {
				mkdirSync(join(dir, "ghostty/src/config"), { recursive: true });
				if (configLine !== null) {
					writeFileSync(
						join(dir, "ghostty/src/config/Config.zig"),
						["/// How long undo stays available.", configLine, ""].join("\n"),
						"utf8",
					);
				}
				const res = spawnSync(
					"bash",
					[
						"-c",
						`set -uo pipefail\ncd '${dir}'\nsubject_present() { [ -"$1" "$2" ]; }\nadd_issue() { echo "ISSUE: $1"; }\n${check}`,
					],
					{ encoding: "utf8" },
				);
				expect(res.status).toBe(0);
				return res.stdout;
			});
		expect(
			issuesFor(
				'@"undo-timeout": Duration = .{ .duration = 5 * std.time.ns_per_s },',
			),
		).toBe("");
		expect(issuesFor('@"undo-timeout": ?Duration = null,')).toContain(
			"ISSUE: ",
		);
		expect(
			issuesFor('@"undo-timeouts": Duration = .{ .duration = 0 },'),
		).toContain("ISSUE: ");
		// With no Config.zig the check has no subject; the path manifest owns that.
		expect(issuesFor(null)).toBe("");
	});

	test("branding verification covers AppleScript, split-focus, tab-title restore, and native fullscreen guardrails", () => {
		const verifyBranding = readFileSync(
			join(repoRoot, "scripts/04-verify-branding.sh"),
			"utf8",
		);
		expect(verifyBranding).not.toContain("ghostty/macos/YEN.sdef");
		expect(verifyBranding).toContain("overlays/macos/YEN.sdef");
		expect(verifyBranding).toContain(
			"Stale AppleScript dictionary path present (Ghostty.sdef)",
		);
		expect(verifyBranding).toContain(
			"pbxproj missing YEN.sdef AppleScript resource reference",
		);
		expect(verifyBranding).toContain(
			"AppleScript sdef / @objc class wiring mismatch or Ghostty residue detected",
		);
		expect(verifyBranding).toContain(
			"AppleScript perform action missing shared automation allowlist guard",
		);
		expect(verifyBranding).toContain(
			"AppleScript perform action missing automation audit logging",
		);
		expect(verifyBranding).toContain(
			"macos-applescript default drifted from true",
		);
		expect(verifyBranding).toContain(
			"Split-focus hit-testing helper missing in TerminalSplitTreeView.swift",
		);
		expect(verifyBranding).toContain(
			"AppKit split-focus hit testing is not using content-view coordinates",
		);
		expect(verifyBranding).toContain(
			"Split-focus content-view hit helper missing descendant ownership guard",
		);
		expect(verifyBranding).toContain(
			"BaseTerminalController titleOverride does not invalidate app/window restorable state",
		);
		expect(verifyBranding).toContain(
			"NSPasteboard opinionated contents helper missing hasOpinionatedStringContents()",
		);
		expect(verifyBranding).toContain(
			"NSPasteboard opinionated contents helper missing clipboard image temp-file prefix",
		);
		expect(verifyBranding).toContain(
			"NSPasteboard opinionated contents helper missing dedicated clipboard image temp root",
		);
		expect(verifyBranding).toContain(
			"NSPasteboard opinionated contents helper missing stale clipboard image pruning",
		);
		expect(verifyBranding).toContain(
			"NSPasteboard opinionated contents helper missing temp-root permission hardening",
		);
		expect(verifyBranding).toContain(
			"NSPasteboard opinionated contents helper missing temp-file permission hardening",
		);
		expect(verifyBranding).toContain(
			"SurfaceView_AppKit performable clipboard routing is not using hasOpinionatedStringContents() for the standard clipboard",
		);
		expect(verifyBranding).toContain(
			"SurfaceView_AppKit performable clipboard routing is not using hasOpinionatedStringContents() for the selection clipboard",
		);
		expect(verifyBranding).toContain(
			"SurfaceView_AppKit pasteSelection validation is not using hasOpinionatedStringContents()",
		);
		expect(verifyBranding).toContain(
			"TerminalController fullscreen notification helper file missing",
		);
		expect(verifyBranding).toContain(
			"TerminalController fullscreen notification path is not routed through the shared helper",
		);
		expect(verifyBranding).toContain(
			"Native fullscreen helper is not using effective fullscreen state",
		);
	});
});

describe("the vendor update fails closed", () => {
	const ghosttyVendorPath = join(repoRoot, "scripts/10-update-ghostty.sh");

	test("[3a/5] pre-overlay diff only runs on a freshly downloaded tree", () => {
		const source = readFileSync(ghosttyVendorPath, "utf8");
		// On SKIP_DOWNLOAD=1 the tree still holds the previous run's prepared
		// engine, so every comparison would be against itself.
		expect(source).toMatch(
			/if \[ "\$SKIP_DOWNLOAD" -ne 0 \]; then\n\s*echo "\[3a\/5\][^"]*skipped[^"]*"\nelse\n/,
		);
		const guarded = source.slice(
			source.indexOf('if [ "$SKIP_DOWNLOAD" -ne 0 ]; then'),
		);
		expect(guarded).toContain(
			"Pre-overlay structural diff (upstream vs overlay)",
		);
		expect(guarded).toContain("OVERLAY_PAIRS=");
	});

	test("the pair manifest drives both relocation and content checks", () => {
		const source = readFileSync(ghosttyVendorPath, "utf8");
		const gate = source.slice(source.indexOf("OVERLAY_PAIRS="));
		// The walk is overlay_pairs_check; tests/200 proves it on fixture trees.
		const walk = readFileSync(
			join(repoRoot, "scripts/lib/overlay-upstream-pairs.sh"),
			"utf8",
		);
		expect(gate).toContain('overlay_pairs_check "$OVERLAY_PAIRS"');

		// Relocation half.
		expect(walk).toContain("upstream counterparts vanished");
		expect(gate).toContain("YEN_VENDOR_ACCEPT_OVERLAY_PAIR_LOSS");
		// Content half: an upstream edit to a file YEN replaces.
		expect(walk).toContain("CHANGED files that YEN replaces wholesale");
		expect(gate).toContain("YEN_VENDOR_ACCEPT_OVERLAY_CONTENT_DRIFT");
		expect(walk).toContain("shasum -a 256");
		// Empty manifest is failure, not "nothing to check".
		expect(gate).toMatch(/if \[ ! -s "\$OVERLAY_PAIRS" \][\s\S]*?exit 1/);
		// Both failure paths roll the tree back.
		expect(gate).toContain("mv ghostty.backup ghostty");
	});

	test("the content-drift env cannot forgive a structural break", () => {
		const source = readFileSync(ghosttyVendorPath, "utf8");
		const gate = source.slice(source.indexOf("OVERLAY_PAIRS="));
		// The pair-loss block exits before the drift block is reached, and its
		// only escape is its own env — a moved file is not "content drift".
		const lossIdx = gate.indexOf('"$OVERLAY_LOST_COUNT" -gt 0');
		const driftIdx = gate.indexOf('"$OVERLAY_DRIFT_COUNT" -gt 0');
		expect(lossIdx).toBeGreaterThan(-1);
		expect(driftIdx).toBeGreaterThan(lossIdx);
		expect(gate).toContain(
			"Structural breaks are NOT covered by the content-drift bypass",
		);
		// A re-pin must never write a short manifest.
		expect(gate).toContain("refusing to re-pin an incomplete manifest");
	});

	test("the vendor updater cannot report success after aborting", () => {
		const source = readFileSync(ghosttyVendorPath, "utf8");
		// Same EXIT-trap-swallows-set-u hole as 05-detect-failures.sh and
		// 13-scan-artifact-fingerprints.sh. This was the THIRD hand-written copy
		// of the sentinel; all three now share one implementation, so the next
		// author cannot forget it. Behavioural coverage: tests/145.
		expect(source).toContain("scripts/lib/gate-receipt.sh");
		expect(source).toContain(
			"gate_begin 10-update-ghostty release_ghostty_vendor_lock",
		);
		expect(source).not.toContain("VENDOR_UPDATE_COMPLETED");
		// bash 3.2 traps are single-slot: a second EXIT trap here would silently
		// replace the abort handler, which is why the lock release is passed to
		// gate_begin instead of installed separately.
		expect(source).not.toMatch(/^trap .* EXIT/m);
		// The receipt must be emitted only after the tracking files are written,
		// so a run that dies mid-update cannot report a successful vendor bump.
		const done = source.indexOf('echo "Vendor update: $VERSION');
		expect(done).toBeGreaterThan(0);
		expect(source.indexOf("gate_end 0")).toBeGreaterThan(done);
	});

	test("branding verification is not skippable when the script is absent", () => {
		const source = readFileSync(ghosttyVendorPath, "utf8");
		// The old shape was `if [ -f "$VERIFY_SCRIPT" ]; then ... fi` with no else,
		// which fell through to deleting ghostty.backup and writing a new baseline.
		expect(source).not.toMatch(/if \[ -f "\$VERIFY_SCRIPT" \]; then/);
		expect(source).toMatch(
			/if \[ ! -f "\$VERIFY_SCRIPT" \]; then[\s\S]*?exit 1\nfi/,
		);
	});
});

// A nil NSMenuItem outlet and a dropped config key are both silent: nothing
// fails to compile, build or launch.
describe("app contracts with upstream", () => {
	test("every AppDelegate menu outlet is connected in the overlay xib", () => {
		// A nil NSMenuItem outlet is silent: optional, so no compile error and
		// no runtime crash — the menu item simply is not there.
		const xib = readFileSync(
			join(repoRoot, "yen-terminal/overlays/macos/Sources/App/MainMenu.xib"),
			"utf8",
		);
		const appDelegate = readFileSync(
			join(
				repoRoot,
				"yen-terminal/overlays/macos/Sources/App/AppDelegate.swift",
			),
			"utf8",
		);
		const declared = [
			...appDelegate.matchAll(/@IBOutlet\s+(?:private\s+)?var\s+(menu\w+)/g),
		]
			.map((m) => m[1])
			.filter((v): v is string => v !== undefined);
		const connected = new Set(
			[...xib.matchAll(/property="(menu\w+)"/g)]
				.map((m) => m[1])
				.filter((v): v is string => v !== undefined),
		);

		expect(declared.length).toBeGreaterThan(50);
		// Every declared outlet must now be connected. menuOpenConfig was the
		// last holdout: upstream binds it to "Preferences…" on Cmd+, which YEN
		// replaced with its Settings panel, so it is restored as "Open
		// Configuration File" with no key equivalent instead.
		const nil = declared.filter((d) => !connected.has(d));
		expect(nil).toEqual([]);
	});

	test("the restored Find menu is wired end to end", () => {
		const xib = readFileSync(
			join(repoRoot, "yen-terminal/overlays/macos/Sources/App/MainMenu.xib"),
			"utf8",
		);
		for (const sel of [
			"find:",
			"findNext:",
			"findPrevious:",
			"findHide:",
			"selectionForFind:",
			"scrollToSelection:",
			"reloadConfig:",
			"changeTabTitle:",
			"toggleReadonly:",
			"openConfig:",
		]) {
			expect(xib).toContain(`selector="${sel}"`);
		}
		// Cmd+, must remain YEN's Settings panel, not upstream's Preferences.
		expect(xib).toContain('title="Settings…" keyEquivalent=","');
		expect((xib.match(/keyEquivalent=","/g) || []).length).toBe(1);
	});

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

	test("every upstream repeatable config key is listed in ManagedConfigDocument.repeatableKeys", () => {
		// ManagedConfigDocument.merged() de-duplicates by key. A repeatable key missing
		// from `repeatableKeys` has every occurrence after the first silently DELETED
		// from the user's config.yen on the next Settings write — a hand-authored
		// 16-line `palette` block destroyed by an unrelated slider drag. Only `keybind`
		// used to be listed, so `palette`, `config-file`, the font-family fallback
		// chain, `link`, `env` and the rest were all being truncated.
		//
		// Re-derive the truth from the vendored schema rather than trusting a
		// hand-maintained list, so a vendor bump that adds a repeatable key fails here
		// instead of silently eating user data.
		const configZig = join(
			repoRoot,
			"yen-terminal/ghostty/src/config/Config.zig",
		);
		// Fail closed, not open. A bare `return` here reports green while checking
		// nothing, and this is the ONLY guard standing between a vendor bump and silent
		// config data loss. Set YEN_ALLOW_MISSING_VENDOR_TREE=1 for the fresh-clone case.
		if (
			!requireGeneratedPath(
				configZig,
				"the repeatable config key check",
				"run scripts/10-update-ghostty.sh",
			)
		)
			return;

		const schema = readFileSync(configZig, "utf8");
		const upstreamRepeatable = collectRepeatableConfigKeys(schema);
		// Keys that accumulate through a CUSTOM type rather than a `Repeatable*` family
		// (`Keybinds`, `Palette`, `KeyRemapSet` today). DERIVED from upstream's own doc
		// comments, not hand-listed: a hand-list is how `key-remap` was missed in the
		// first place, and a hand-list cannot fail when upstream adds the next one.
		addDocumentedRepeatableConfigKeys(upstreamRepeatable, schema);
		// `palette` and `keybind` accumulate but are not documented with that phrasing.
		upstreamRepeatable.add("palette");
		upstreamRepeatable.add("keybind");

		// Fail closed if the doc-comment sweep stops finding the key it was written for.
		expect(
			upstreamRepeatable.has("key-remap"),
			"key-remap must be DISCOVERED from Config.zig, not hand-listed",
		).toBe(true);

		// Sanity-check the extraction itself, so a schema reshuffle cannot turn this
		// into a vacuous pass over an empty set.
		expect(upstreamRepeatable.size).toBeGreaterThanOrEqual(15);
		expect(upstreamRepeatable.has("config-file")).toBe(true);
		expect(upstreamRepeatable.has("font-family")).toBe(true);

		const documentSource = readFileSync(
			join(
				repoRoot,
				"yen-terminal/overlays/macos/Sources/Features/Settings/ManagedConfigDocument.swift",
			),
			"utf8",
		);
		const declared = extractManagedRepeatableKeys(documentSource);

		const missing = [...upstreamRepeatable].filter((key) => !declared.has(key));
		expect(
			missing,
			`repeatable keys missing from repeatableKeys: ${missing.join(", ")}`,
		).toEqual([]);
	});
});

// A synchronized group finds its sources by folder name on disk. A group whose
// folder is missing compiles no source, and the build still exits 0: 28 UI
// tests in 6 files once never ran that way.
describe("the host project's synchronized groups", () => {
	test("every synchronized-group folder exists on disk", () => {
		const app = join(repoRoot, "yen-app");
		const source = readFileSync(
			join(app, "YEN.xcodeproj/project.pbxproj"),
			"utf8",
		);
		const groups = [
			...source.matchAll(
				/isa = PBXFileSystemSynchronizedRootGroup;[\s\S]*?path = ([^;]+);/g,
			),
		].map((match) => (match[1] ?? "").trim().replace(/^"|"$/g, ""));
		expect(groups.length).toBeGreaterThan(0);
		const missingIn = (dir: string) =>
			groups.filter((folder) => !existsSync(join(dir, folder)));
		// A folder that is not there must be named, not passed over.
		expect(missingIn(join(app, "no-such-folder"))).toEqual(groups);
		expect(missingIn(app)).toEqual([]);
	});
});
