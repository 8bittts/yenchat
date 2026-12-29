import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";

const INHERITED = "yen-app/inherited/macos/Sources/YEN";
const OVERLAY = "yen-terminal/overlays/macos/Sources/YEN";
/** The app's own environment variables and build conditions. */
const OWN =
	/^YEN_(VT_DEBUG|TYPED_CONFIG|DIRECT_PANES|CONFIG_PATH|MAC_LAUNCH_SOURCE|SURFACE_ID)$/;

function engineNames(path: string) {
	const code = readFileSync(path, "utf8").replace(/^\s*\/\/.*$/gm, "");
	const names = code.match(/\b(?:YENKit|yen_[a-z]\w*|YEN_[A-Z]\w*)\b/g) ?? [];
	return [...new Set(names)].filter((name) => !OWN.test(name)).sort();
}

describe("the values that a pane and the app share", () => {
	test.each([
		`${INHERITED}/Ghostty.Action.swift`,
		`${INHERITED}/Ghostty.ChildExitedMessage.swift`,
		`${INHERITED}/Ghostty.ClipboardConfirmationRequest.swift`,
		`${INHERITED}/Ghostty.Command.swift`,
		`${INHERITED}/GhosttyPackage.swift`,
		`${INHERITED}/NSEvent+Extension.swift`,
		`${INHERITED}/Surface View/SurfaceView.swift`,
		`${OVERLAY}/DirectSurface.swift`,
		`${OVERLAY}/RawKey.swift`,
		`${OVERLAY}/TypedConfig.swift`,
	])("%s names no type of the engine", (path) => {
		expect(engineNames(path)).toEqual([]);
	});

	// The shortcut of a key sequence, the modifier keys and the app handle still have the engine's types.
	test.each([
		[
			`${OVERLAY}/DirectEvents.swift`,
			/^(YENKit|yen_input_(trigger_s|mods_e)|YEN_TRIGGER_\w+|YEN_KEY_UNIDENTIFIED)$/,
		],
		[
			`${INHERITED}/Surface View/SurfaceView_AppKit.swift`,
			/^(YENKit|yen_app_t|YEN_MODS_\w+)$/,
		],
	])("%s names no other type of the engine", (path, left) => {
		expect(engineNames(path).filter((name) => !left.test(name))).toEqual([]);
	});

	test("the search finds the names it looks for", () => {
		expect(engineNames(`${OVERLAY}/EngineBoundary.swift`)).toContain(
			"yen_init",
		);
	});
});
