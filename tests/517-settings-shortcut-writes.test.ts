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
        case "record":
            guard store.update(stableId: id(parts[1]), trigger: KeybindRegistry.parseTrigger(parts[2])!) == .recorded
            else { fatalError(step) }
        case "reset": store.reset(stableId: id(parts[1]))
        case "restore": store.restoreDefaults()
        case "global": store.setGlobal(parts[2] == "on", action: parts[1])
        case "save":
            let lines = (try ManagedConfigFile.read(host.keybindConfigPath) ?? "").components(separatedBy: .newlines)
            try ManagedConfigFile.write(store.merged(into: lines).joined(separator: "\\n"), to: host.keybindConfigPath)
            store.markSaved()
        case "outside":
            let line = step.dropFirst("outside ".count)
            let contents = try ManagedConfigFile.read(host.keybindConfigPath) ?? ""
            try ManagedConfigFile.write(contents + "\\n" + line, to: host.keybindConfigPath)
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
/** Runs the steps on a config file and returns the file. */
function drive(config: string, ...steps: string[]): string {
	const path = join(root, `config-${next++}.yen`);
	writeFileSync(path, config);
	const ran = spawnSync(binary, [path, ...steps], { encoding: "utf8" });
	expect(ran.status, ran.stderr).toBe(0);
	return readFileSync(path, "utf8");
}

const defaults: Record<string, string> = {
	"super+d": "new_split:right",
	"shift+super+d": "new_split:down",
	"super+t": "new_tab",
	"super+n": "new_window",
	"ctrl+backquote": "toggle_quick_terminal",
};

/** The triggers the engine binds to `action` after it reads `config`. */
function triggers(config: string, action: string): string[] {
	const bound = new Map(Object.entries(defaults));
	for (const line of config.split("\n")) {
		const match = /^keybind = (?:global:)?(\S+?)=(\S+)$/.exec(line);
		if (!match?.[1] || !match[2]) continue;
		if (match[2] === "unbind") bound.delete(match[1]);
		else bound.set(match[1], match[2]);
	}
	return [...bound].filter(([, a]) => a === action).map(([t]) => t);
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

	test("the Quick Terminal prefix is written and removed", () => {
		const on = drive("", "open", "global toggle_quick_terminal on", "save");
		expect(on).toBe("\nkeybind = global:ctrl+backquote=toggle_quick_terminal");
		expect(drive(on, "open", "global toggle_quick_terminal off", "save")).toBe(
			"",
		);
	});
});
