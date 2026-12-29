import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { Glob } from "bun";

const INHERITED = "yen-app/inherited/macos/Sources/YEN";
const OVERLAY = "yen-terminal/overlays/macos/Sources/YEN";
/** The app's own environment variables and build conditions. */
const OWN =
	/^YEN_(VT_DEBUG|TYPED_CONFIG|DIRECT_PANES|WITHOUT_ENGINE|CONFIG_PATH|MAC_LAUNCH_SOURCE|SURFACE_ID)$/;

const ENGINE_TYPES = /\b(?:YENKit|yen_[a-z]\w*|YEN_[A-Z]\w*)\b/g;
/** With the app's own code around the engine, which goes with it. */
const ENGINE_CODE =
	/\b(?:YENKit|EngineSurface|EngineCallbacks|yen_[a-z]\w*|YEN_[A-Z]\w*)\b/g;

/** The conditions of `54 --without-engine`. */
const WITHOUT_ENGINE = new Set([
	"YEN_VT_DEBUG",
	"YEN_DIRECT_PANES",
	"YEN_TYPED_CONFIG",
	"YEN_WITHOUT_ENGINE",
]);

/** The lines that the compiler reads under the conditions. It refuses a form of `#if` that no source has yet. */
function compiled(source: string, conditions: Set<string>) {
	const blocks: { active: boolean; done: boolean }[] = [];
	const holds = (condition: string) =>
		condition.split("&&").every((word) => {
			const match = /^(!?)(\w+|\w+\([^()]*\))$/.exec(word.trim());
			if (!match) throw new Error(`Unreadable condition: ${condition}`);
			return conditions.has(match[2] ?? "") !== (match[1] === "!");
		});
	const kept = source.split("\n").filter((line) => {
		const [, word, condition] =
			/^\s*#(if|elseif|else|endif)\b\s*(.*?)\s*(?:\/\/.*)?$/.exec(line) ?? [];
		const block = blocks.at(-1);
		if (word === "if") {
			const active = holds(condition ?? "");
			blocks.push({ active, done: active });
		} else if (word === "endif") {
			blocks.pop();
		} else if (word && block) {
			block.active = !block.done && (word === "else" || holds(condition ?? ""));
			block.done ||= block.active;
		}
		return !word && blocks.every(({ active }) => active);
	});
	if (blocks.length > 0) throw new Error("An #if has no end");
	return kept.join("\n");
}

function engineNames(path: string, conditions?: Set<string>) {
	const source = readFileSync(path, "utf8");
	const code = (conditions ? compiled(source, conditions) : source)
		.replace(/^\s*\/\/.*$/gm, "")
		.replace(/"[^"\n]*"/g, "");
	const names = code.match(conditions ? ENGINE_CODE : ENGINE_TYPES) ?? [];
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

	// The compiler proves the rest: `54 --without-engine` has no YENKit to import.
	test("an app without the engine names nothing of it", () => {
		const left = [
			"yen-app/inherited/macos/Sources",
			"yen-terminal/overlays/macos/Sources",
		]
			.flatMap((root) =>
				[...new Glob("**/*.swift").scanSync(root)].map(
					(path) => `${root}/${path}`,
				),
			)
			.filter((path) => engineNames(path, WITHOUT_ENGINE).length > 0);
		// The keys of the app still have the engine's types here.
		expect(left.sort()).toEqual([
			`${INHERITED}/Ghostty.Input.swift`,
			`${INHERITED}/Surface View/SurfaceView_AppKit.swift`,
			`${OVERLAY}/DirectEvents.swift`,
		]);
	});

	test("the conditions choose the lines that the compiler reads", () => {
		const source =
			"#if A\na\n#if !B\nb\n#endif\n#elseif B\nc\n#else\nd\n#endif\ne";
		const lines = (...on: string[]) =>
			compiled(source, new Set(on)).split("\n").join("");
		expect([lines("A"), lines("A", "B"), lines("B"), lines()]).toEqual([
			"abe",
			"ae",
			"ce",
			"de",
		]);
		expect(() => compiled("#if A || B\n#endif", new Set())).toThrow();
	});

	test("the search finds the names it looks for", () => {
		expect(engineNames(`${OVERLAY}/EngineBoundary.swift`)).toContain(
			"yen_init",
		);
	});
});
