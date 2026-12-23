import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Builds the shortcut list Settings shows with the merger that writes it, and
// drives both against a real config file. The result is judged by what the
// engine binds: a line binds or unbinds one trigger, and the last line wins.

const settings = join(
	process.cwd(),
	"yen-terminal/overlays/macos/Sources/Features/Settings",
);
const root = mkdtempSync(join(tmpdir(), "yen-shortcut-writes-"));
const binary = join(root, "shortcuts");
afterAll(() => rmSync(root, { recursive: true, force: true }));

const driver = `
import Cocoa

enum YEN {
    struct Log { func info(_ message: String) {} }
    static let logger = Log()
}
enum LayoutTemplate: CaseIterable { case single; var displayName: String { "Single" } }
enum DictationEnablement { static let isEnabled = false }
enum SettingsStatusSeverity { case success, info, warning, error }

@MainActor
final class Host: SettingsKeybindHost {
    let keybindConfigPath = CommandLine.arguments[1]
    let keybindShortcutsPaneIsSelected = true
    let keybindSettingsWindowIsVisible = true
    func keybindShowStatus(_ message: String, severity: SettingsStatusSeverity, duration: TimeInterval) {}
    func keybindEntriesDidChange() {}
}

try MainActor.assumeIsolated {
    ConflictDetector._testSetInstalledKnownAppBundleIDs([])
    let host = Host()
    let store = SettingsKeybindStore()
    store.host = host
    @MainActor func id(_ action: String) -> String { store.entries.first { $0.action == action }!.stableId }
    for step in CommandLine.arguments.dropFirst(2) {
        let parts = step.split(separator: " ").map(String.init)
        switch parts[0] {
        case "open": store.load()
        case "list":
            for entry in KeybindRegistry.defaults where entry.isEditable {
                print("\\(entry.action)\\t\\(entry.defaultTrigger.configString)")
            }
        case "keys":
            let entry = store.entries.first { $0.action == parts[1] }!
            print("keys\\t\\(entry.hasKeys ? entry.currentTrigger.configString : "none")")
        case "record":
            guard store.update(stableId: id(parts[1]), trigger: KeybindRegistry.parseTrigger(parts[2])!) == .recorded
            else { fatalError(step) }
        case "reset": store.reset(stableId: id(parts[1]))
        case "restore": store.restoreDefaults()
        case "global": store.setGlobal(parts[2] == "on", action: parts[1])
        case "save":
            let lines = ManagedConfigDocument.lines(of: try ManagedConfigFile.read(host.keybindConfigPath) ?? "")
            try ManagedConfigFile.write(store.merged(into: lines).joined(separator: "\\n"), to: host.keybindConfigPath)
            store.markSaved()
        case "outside":
            let line = step.dropFirst("outside ".count)
            let contents = try ManagedConfigFile.read(host.keybindConfigPath) ?? ""
            try ManagedConfigFile.write(contents + "\\n" + line, to: host.keybindConfigPath)
        case "edit":
            let change = step.dropFirst("edit ".count).components(separatedBy: " -> ")
            let contents = try ManagedConfigFile.read(host.keybindConfigPath)!
            guard contents.contains(change[0]) else { fatalError(step) }
            try ManagedConfigFile.write(
                contents.replacingOccurrences(of: change[0], with: change[1]), to: host.keybindConfigPath)
        default: fatalError(step)
        }
    }
    print("done")
}
`;

beforeAll(() => {
	const main = join(root, "main.swift");
	writeFileSync(main, driver);
	const built = spawnSync(
		"/usr/bin/xcrun",
		[
			"swiftc",
			"-swift-version",
			"5",
			"-D",
			"DEBUG",
			"-module-cache-path",
			join(root, "modules"),
			"-o",
			binary,
			...[
				"ManagedConfigDocument",
				"KeybindRegistry",
				"KeybindConfigMerger",
				"SettingsKeybindStore",
				"ConflictDetector",
				"GenerationalMainActorTask",
				"KeyRecorderView",
				"PhysicalDigitRowKeyCodes",
			].map((name) => join(settings, `${name}.swift`)),
			main,
		],
		{ encoding: "utf8" },
	);
	expect(built.status, built.stderr).toBe(0);
}, 300_000);

let next = 0;
function run(config: string, steps: string[]) {
	const path = join(root, `config-${next++}.yen`);
	writeFileSync(path, config);
	const ran = spawnSync(binary, [path, ...steps], { encoding: "utf8" });
	expect(ran.status, ran.stderr).toBe(0);
	return { file: readFileSync(path, "utf8"), printed: ran.stdout };
}

/** Runs the steps on a config file and returns the file. */
function drive(config: string, ...steps: string[]): string {
	return run(config, steps).file;
}

/** The keys the row of `action` shows after the steps, or "none". */
function shownKeys(action: string, config: string, ...steps: string[]): string {
	const { printed } = run(config, [...steps, `keys ${action}`]);
	return /^keys\t(.+)$/m.exec(printed)?.[1] ?? "no row";
}

/** Key names the engine still accepts for another key. */
const engineAliases: Record<string, string> = {
	left_bracket: "<bracket_left>",
	right_bracket: "<bracket_right>",
	up: "<arrow_up>",
	down: "<arrow_down>",
	left: "<arrow_left>",
	right: "<arrow_right>",
	plus: "+",
	apostrophe: "'",
};

/** One trigger as the engine tells it apart: `=` is a character, `<equal>` a key. */
function engineTrigger(modifiers: string[], key: string): string {
	const named =
		key.length === 1 || key.startsWith("<")
			? key
			: (engineAliases[key] ?? `<${key}>`);
	return [...[...modifiers].sort(), named].join("+");
}

function trigger(spelled: string): string {
	const parts = spelled.endsWith("+")
		? [...spelled.slice(0, -2).split("+"), "+"]
		: spelled.split("+");
	return engineTrigger(parts.slice(0, -1), parts.at(-1) ?? "");
}

/** The engine omits a default parameter where the list names it, and the other way. */
const bare = (action: string) => action.replace(/(:mixed|:this|,plain)$/, "");

/** The shortcuts the vendored engine source binds on macOS. */
function engineDefaults(): Map<string, string> {
	const source = readFileSync(
		join(process.cwd(), "yen-terminal/ghostty/src/config/Config.zig"),
		"utf8",
	);
	const body = source
		.slice(source.indexOf("pub const Keybinds = struct"))
		.replace(
			/\n {8}if \(comptime !builtin\.target\.os\.tag\.isDarwin\(\)\) \{[\s\S]*?\n {8}\}/,
			"",
		);
	const bound = new Map<string, string>();
	const entry =
		/\.\{ \.key = \.\{ \.(unicode|physical) = (?:'(\\?.)'|\.(\w+)) \}(?:, \.mods = (inputpkg\.ctrlOrSuper\()?(?:\.\{([^}]*)\}|(mods))\)?)? \},\s*(?:\.\{ \.(\w+) = (.*?) \}|\.(\w+)),\n/g;
	for (const [
		,
		,
		char,
		name,
		isSuper,
		mods,
		isMods,
		tagged,
		raw,
		plain,
	] of body.matchAll(entry)) {
		const modifiers = [...(mods ?? "").matchAll(/\.(\w+) = true/g)].map(
			(m) => m[1] ?? "",
		);
		// The copy and paste entries share a constant that is Command on macOS.
		if (isSuper || isMods) modifiers.push("super");
		const action = tagged ?? plain ?? "";
		const value = (raw ?? "")
			.replace(/^\.?\{ ?\}?|\}$/g, "")
			.replaceAll("\\\\", "\\")
			.replace(/[". ]/g, "");
		bound.set(
			engineTrigger(modifiers, char?.at(-1) ?? `<${name}>`),
			bare(value ? `${action}:${value}` : action),
		);
	}
	for (let tab = 1; tab <= 8; tab++) {
		bound.set(`super+${tab}`, `goto_tab:${tab}`);
		bound.set(`super+<digit_${tab}>`, `goto_tab:${tab}`);
	}
	bound.set("super+9", "last_tab");
	return bound;
}

/** What the engine binds after it reads `config`. */
function bindings(config: string): Map<string, string> {
	const bound = engineDefaults();
	for (const line of config.split("\n")) {
		const match = /^keybind = (?:global:)?(.+?)=(?![=+])(\S+)$/.exec(line);
		if (!match?.[1] || !match[2]) continue;
		if (match[2] === "unbind") bound.delete(trigger(match[1]));
		else bound.set(trigger(match[1]), bare(match[2]));
	}
	return bound;
}

/** The triggers the engine binds to `action` after it reads `config`. */
function triggers(config: string, action: string): string[] {
	return [...bindings(config)].filter(([, a]) => a === action).map(([t]) => t);
}

/** Each shortcut the user can change: its action and its default as written. */
function editableRows(): { action: string; spelled: string }[] {
	const ran = spawnSync(binary, [join(root, "none.yen"), "list"], {
		encoding: "utf8",
	});
	expect(ran.status, ran.stderr).toBe(0);
	return ran.stdout
		.split("\n")
		.filter((line) => line.includes("\t"))
		.map((line) => {
			const [action = "", spelled = ""] = line.split("\t");
			return { action, spelled };
		});
}

describe("a Settings write and the shortcut lines", () => {
	test("a save with no shortcut change keeps every line", () => {
		const config = [
			"keybind = super+y=new_tab",
			"keybind = super+t=new_tab",
			"keybind = ctrl+x=ignore",
			"keybind = super+n=unbind",
			"keybind = global:ctrl+backquote=toggle_quick_terminal",
		].join("\n");
		expect(drive(config, "open", "save")).toBe(config);
		expect(drive(config, "save")).toBe(config);
	});

	test("a shortcut added outside survives a save from an older list", () => {
		const line = "keybind = super+y=new_tab";
		const saved = drive("", "open", `outside ${line}`, "save");
		expect(triggers(saved, "new_tab")).toEqual(["super+t", "super+y"]);
		const recorded = drive(
			"",
			"open",
			`outside ${line}`,
			"record new_window super+u",
			"save",
		);
		expect(triggers(recorded, "new_tab")).toEqual(["super+t", "super+y"]);
		expect(triggers(recorded, "new_window")).toEqual(["super+u"]);
	});

	test("recording one shortcut leaves another action's extra shortcut alone", () => {
		const saved = drive(
			"keybind = super+y=new_tab",
			"open",
			"record new_window super+u",
			"save",
		);
		expect(triggers(saved, "new_tab")).toEqual(["super+t", "super+y"]);
	});

	test("recording replaces the action's own shortcuts", () => {
		const saved = drive(
			"keybind = super+y=new_tab",
			"open",
			"record new_tab super+u",
			"save",
		);
		expect(triggers(saved, "new_tab")).toEqual(["super+u"]);
	});

	test("two swapped shortcuts both work, in one save or in two", () => {
		const first = "record new_split:right super+t";
		const second = "record new_tab super+d";
		for (const steps of [
			["open", first, second, "save"],
			["open", first, "save", second, "save"],
			["open", second, "save", first, "save"],
			["open", first, "save", "open", second, "save"],
		]) {
			const saved = drive("", ...steps);
			expect(triggers(saved, "new_split:right"), saved).toEqual(["super+t"]);
			expect(triggers(saved, "new_tab"), saved).toEqual(["super+d"]);
		}
	});

	describe("a remap edited by hand while Settings is open", () => {
		const remap = "keybind = super+t=unbind\nkeybind = super+y=new_tab";
		const other = ["record new_window super+u", "save"];

		test("keeps its new keys when another shortcut changes", () => {
			const edit = "edit super+y=new_tab -> super+k=new_tab";
			const saved = drive(remap, "open", edit, ...other);
			expect(triggers(saved, "new_tab"), saved).toEqual(["super+k"]);
			expect(triggers(saved, "new_window")).toEqual(["super+u"]);
			expect(
				triggers(
					drive(
						remap,
						"open",
						edit,
						...other,
						"record new_split:down super+j",
						"save",
					),
					"new_tab",
				),
			).toEqual(["super+k"]);
		});

		test("stays removed when another shortcut changes", () => {
			const saved = drive(remap, "open", `edit ${remap} -> # none`, ...other);
			expect(triggers(saved, "new_tab"), saved).toEqual(["super+t"]);
		});

		test("moved off a number, does not unbind that number again", () => {
			const saved = drive(
				"",
				"open",
				"record new_tab super+5",
				"save",
				"edit super+5=new_tab -> super+k=new_tab",
				"edit \nkeybind = super+digit_5=unbind -> ",
				...other,
			);
			expect(triggers(saved, "new_tab"), saved).toEqual(["super+k"]);
			expect(triggers(saved, "goto_tab:5"), saved).toContain("super+<digit_5>");
		});
	});

	test("every hand-written shortcut of a remapped action survives another change", () => {
		const lines = [
			"keybind = super+t=unbind",
			"keybind = super+y=new_tab",
			"keybind = super+k=new_tab",
			"keybind = ctrl+a>c=new_tab",
		];
		const saved = drive(
			lines.join("\n"),
			"open",
			"record new_window super+u",
			"save",
		);
		for (const line of lines) expect(saved.split("\n")).toContain(line);
		expect(triggers(saved, "new_tab"), saved).toContain("super+y");
		expect(triggers(saved, "new_tab"), saved).toContain("super+k");
	});

	test("resetting one of two swapped shortcuts keeps the other", () => {
		const saved = drive(
			"",
			"open",
			"record new_split:right super+t",
			"record new_tab super+y",
			"save",
			"reset new_split:right",
			"save",
		);
		expect(triggers(saved, "new_split:right"), saved).toEqual(["super+d"]);
		expect(triggers(saved, "new_tab"), saved).toEqual(["super+y"]);
	});

	test("a shortcut moved onto a hand-written binding keeps that binding's owner honest", () => {
		// The user's own line binds Cmd + D to another action. Recording a new
		// shortcut for Split Right must not unbind it.
		const saved = drive(
			"keybind = super+d=new_window",
			"open",
			"record new_split:right super+u",
			"save",
		);
		expect(triggers(saved, "new_window"), saved).toContain("super+d");
		expect(triggers(saved, "new_split:right"), saved).toEqual(["super+u"]);
	});

	test("restoring the defaults removes every remap, also one added outside", () => {
		const saved = drive(
			"# mine\nkeybind = ctrl+x=ignore",
			"open",
			"record new_tab super+u",
			"save",
			"outside keybind = super+y=new_window",
			"restore",
			"save",
		);
		expect(saved).toBe("# mine\nkeybind = ctrl+x=ignore");
	});

	describe("a default shortcut that a line of the file unbinds", () => {
		const unbound = "keybind = super+t=unbind";

		test("shows keys as long as the engine still runs its action with them", () => {
			for (const [action, ...lines] of [
				["new_tab", "super+t=unbind"],
				["new_tab", "cmd+t=unbind", "super+t=new_tab"],
				["new_tab", "super+t=unbind", "super+t=new_window"],
				["goto_tab:1", "cmd+1=unbind"],
				["goto_tab:1", "super+digit_1=unbind"],
				["goto_tab:1", "super+1=unbind", "super+digit_1=unbind"],
				["toggle_quick_terminal", "ctrl+`=unbind"],
				["toggle_quick_terminal", "ctrl+backquote=unbind"],
				["increase_font_size:1", "super+equal=unbind"],
				["increase_font_size:1", "super+==unbind"],
			]) {
				const config = lines.map((line) => `keybind = ${line}`).join("\n");
				const row = editableRows().find((r) => r.action === action);
				if (!action || !row) throw new Error(`no row for ${action}`);
				const names = [
					trigger(row.spelled),
					trigger(row.spelled).replace(/\+(\d)$/, "+<digit_$1>"),
				];
				// The model reads `super` only, and the engine takes `cmd` for it.
				const bound = bindings(config.replaceAll("cmd+", "super+"));
				const works = names.some((name) => bound.get(name) === bare(action));
				expect(shownKeys(action, config, "open"), config).toBe(
					works ? row.spelled : "none",
				);
			}
		});

		test("comes back when every shortcut is restored", () => {
			const steps = ["open", "restore", "save"];
			expect(triggers(drive(unbound, ...steps), "new_tab")).toEqual([
				"super+t",
			]);
			expect(shownKeys("new_tab", unbound, ...steps, "open")).toBe("super+t");
			const digits = "keybind = super+1=unbind\nkeybind = super+digit_1=unbind";
			expect(drive(digits, ...steps)).toBe("");
		});

		test("comes back when the row is recorded and reset before a save", () => {
			const steps = ["record new_tab super+t", "reset new_tab", "save"];
			expect(triggers(drive(unbound, "open", ...steps), "new_tab")).toEqual([
				"super+t",
			]);
		});

		test("stays unbound when another shortcut changes", () => {
			const saved = drive(unbound, "open", "record new_window super+u", "save");
			expect(triggers(saved, "new_tab"), saved).toEqual([]);
		});

		test("can go to another action without a false duplicate", () => {
			const steps = ["open", "record new_window super+t", "save", "open"];
			expect(shownKeys("new_window", unbound, ...steps)).toBe("super+t");
			expect(shownKeys("new_tab", unbound, ...steps)).toBe("none");
		});

		test("shows its keys when the any-app switch binds them again", () => {
			const action = "toggle_quick_terminal";
			const config = "keybind = ctrl+backquote=unbind";
			const steps = ["open", `global ${action} on`];
			expect(shownKeys(action, config, ...steps)).toBe("ctrl+backquote");
			expect(shownKeys(action, config, ...steps, "save", "open")).toBe(
				"ctrl+backquote",
			);
		});
	});

	test("the Quick Terminal prefix is written and removed", () => {
		const on = drive("", "open", "global toggle_quick_terminal on", "save");
		expect(on).toBe("\nkeybind = global:ctrl+backquote=toggle_quick_terminal");
		expect(drive(on, "open", "global toggle_quick_terminal off", "save")).toBe(
			"",
		);
	});

	test("every shown default is the shortcut the engine uses", () => {
		const engine = engineDefaults();
		const rows = editableRows();
		expect(rows.length).toBeGreaterThan(50);
		const wrong = rows.filter(
			({ action, spelled }) => engine.get(trigger(spelled)) !== bare(action),
		);
		expect(wrong).toEqual([]);
	});

	test("changing a shortcut frees the old one, and a reset restores the file", () => {
		const stillBound: string[] = [];
		for (const { action, spelled } of editableRows()) {
			const saved = drive(
				"",
				"open",
				`record ${action} ctrl+alt+super+f12`,
				"save",
			);
			const bound = bindings(saved);
			expect(bound.get("alt+ctrl+super+<f12>")).toBe(bare(action));
			const old = [
				trigger(spelled),
				trigger(spelled).replace(/\+(\d)$/, "+<digit_$1>"),
			];
			if (old.some((t) => bound.get(t) === bare(action)))
				stillBound.push(spelled);
			expect(drive(saved, "open", `reset ${action}`, "save")).toBe("");
		}
		expect(stillBound).toEqual([]);
	}, 60_000);

	test("a number recorded for another action wins over the tab shortcut", () => {
		const saved = drive("", "open", "record new_tab super+5", "save");
		// The engine looks up the physical key before the character.
		expect(bindings(saved).get("super+<digit_5>") ?? "new_tab").toBe("new_tab");
		expect(bindings(saved).get("super+5")).toBe("new_tab");
		expect(drive(saved, "open", "reset new_tab", "save")).toBe("");
	});

	test("a recorded punctuation key is written as its character", () => {
		for (const [recorded, written] of [
			["super+u", "super+u"],
			["ctrl+super+minus", "ctrl+super+-"],
			["ctrl+super+slash", "ctrl+super+/"],
			["ctrl+super+left_bracket", "ctrl+super+["],
			["alt+super+equal", "alt+super+="],
		]) {
			const saved = drive("", "open", `record new_tab ${recorded}`, "save");
			expect(saved).toContain(`keybind = ${written}=new_tab`);
			expect(drive(saved, "open", "save")).toBe(saved);
			expect(drive(saved, "open", "reset new_tab", "save")).toBe("");
		}
	});
});
