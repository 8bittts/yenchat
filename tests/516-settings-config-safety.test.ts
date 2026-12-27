import { describe, expect, test } from "bun:test";
import {
	chmodSync,
	existsSync,
	lstatSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	statSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { SwiftProgram } from "./fixtures/swift-program";

// The 3 ways YEN writes config.yen, against real files: a Settings change, the
// repair of the theme line at launch, and a reset that fails and puts the old
// state back. Each changes only what it must, a file that YEN cannot read or
// may not write is never replaced, and a linked config stays a link.

const settings = "yen-terminal/overlays/macos/Sources/Features/Settings";
const reset = readFileSync(
	join(process.cwd(), settings, "SettingsConfigurationReset.swift"),
	"utf8",
);

const program = new SwiftProgram(
	["ManagedConfigDocument", "SettingsThemeConfigText", "ThemeConfigRepair"].map(
		(name) => `${settings}/${name}.swift`,
	),
	() => `
${reset.replaceAll("UserDefaults = .standard", "UserDefaults = noDefaults")}

/// What a reset also puts back, which is not the config file.
final class NoDefaults: UserDefaults {
    override func object(forKey key: String) -> Any? { nil }
    override func set(_ value: Any?, forKey key: String) {}
    override func removeObject(forKey key: String) {}
}
let noDefaults = NoDefaults()
struct WorkspacePreferenceState {}
struct WindowBorderPreferenceState {}
enum WindowBorderPreferences {
    static func state() -> WindowBorderPreferenceState { .init() }
    static func store(_ state: WindowBorderPreferenceState) {}
}
enum PersistentSessions { static let enabledDefaultsKey = "sessions" }
struct NotificationSoundManager {
    static let shared = NotificationSoundManager()
    let soundWhenFocused = false, bannerWhenFocused = false
    func soundName() -> String { "" }
}
enum SettingsController {
    static func resolveConfigPath(
        environment: [String: String], homeDirectory: String, bundleIdentifier: String
    ) -> String { fatalError() }
}

typealias Entry = ManagedConfigDocument.Entry
let arguments = CommandLine.arguments
let path = arguments[2]

/// \`key=value;key=value\` per setting; \`key\` alone is a setting with no line.
func values(_ text: String) -> [String: [Entry]] {
    var values: [String: [Entry]] = [:]
    for part in text.split(separator: ";") {
        let pair = part.split(separator: "=", maxSplits: 1).map(String.init)
        values[pair[0]] = pair.count == 2 ? [Entry(key: pair[0], value: pair[1])] : []
    }
    return values
}

switch arguments[1] {
case "entries":
    for line in arguments.dropFirst(2) {
        print(ManagedConfigDocument.entry(from: line).map { "[\\($0.key)][\\($0.value)]" } ?? "none")
    }
case "save":
    let saved = values(arguments[3]), now = values(arguments[4])
    let document = ManagedConfigDocument(
        settings: now.keys.sorted().flatMap { now[$0]! },
        hasSelectedTheme: !(now["theme"] ?? []).isEmpty,
        hasBackgroundImage: !(now["background-image"] ?? []).isEmpty,
        unchangedKeys: ManagedConfigDocument.unchangedKeys(since: saved, now: now)
    )
    do {
        let lines = ManagedConfigDocument.lines(of: try ManagedConfigFile.read(path) ?? "")
        try ManagedConfigFile.write(document.merged(intoExistingLines: lines).joined(separator: "\\n"), to: path)
        print("written")
    } catch { print("failed: \\(error.localizedDescription)") }
case "launch":
    print(ThemeConfigRepair.repairConfigFile(in: .init(
        configPath: path, userThemesDirectory: arguments[3],
        bundledThemesDirectory: arguments[4], otherConfigPaths: [])) ? "written" : "left")
case "reset":
    try MainActor.assumeIsolated {
        let rollback = SettingsConfigurationReset.captureRollbackState(
            configPath: path, workspace: .init(),
            dictation: .init(liveTranscriptPreviewEnabled: false, translateOnDictateEnabled: false,
                             targetLanguageIdentifier: "", inputDeviceIdentifier: ""))
        if arguments[3] == "written" { try "reset".write(toFile: path, atomically: true, encoding: .utf8) }
        SettingsConfigurationReset.restoreStoredState(rollback, configPath: path)
    }
default: fatalError()
}
`,
);

/** A new folder for config.yen, with the themes the user has and YEN ships. */
function folder() {
	const at = mkdtempSync(join(program.root, "case-"));
	const [own, shipped] = [join(at, "dot-config/yen"), join(at, "shipped")];
	mkdirSync(shipped);
	mkdirSync(join(at, "dot-config"));
	writeFileSync(join(shipped, "YEN"), "");
	return { path: join(at, "config.yen"), own, shipped };
}
type Folder = ReturnType<typeof folder>;

const run = (...args: string[]) => program.run(args).trim();
const save = (path: string, loaded: string, now: string) =>
	run("save", path, loaded, now);
const launch = ({ path, own, shipped }: Folder) =>
	run("launch", path, join(own, "themes"), shipped);
const text = (path: string) => readFileSync(path, "utf8");

/** Characters that end a line elsewhere, but not for the engine (`LineIterator` in cli/args.zig). */
const comments = ["\u2028", "\u2029", "\u0085", "\f", "\v", "\r"]
	.map((separator) => `# sizes${separator}font-size = 40\n`)
	.join("");

describe("a Settings change", () => {
	const many = [
		"# mine",
		"shell-integration-features = sudo",
		// The panel shows 14 for the last of these.
		"font-size = 12.5",
		"font-size = 13.5",
		"cursor-style = block_hollow",
		"theme = Nord",
		"background = #000000",
		"palette = 0=#111111",
		'background-image = "/tmp/a.png"',
		"background-image-fit = contain",
		"scrollbar = system",
		"unknown-key = kept",
		"shell-integration-features = cursor",
		"",
	].join("\n");
	const shown =
		"font-size=14;cursor-style=block;theme=Nord;background-image=x;scrollbar=";

	test.each([
		[
			"replaces its own setting and leaves every other line alone",
			many,
			[`${shown}system`, `${shown}never`],
			many.replace("scrollbar = system", "scrollbar = never"),
		],
		[
			"adds only its own setting to a file without settings",
			"# mine\n",
			["font-size=13;scrollbar=system", "font-size=13;scrollbar=never"],
			"# mine\n\nscrollbar = never",
		],
		[
			"keeps the user's line that says windows are not restored",
			"window-save-state = never\nfont-size = 20",
			["font-size=20", "font-size=16"],
			"window-save-state = never\nfont-size = 16",
		],
		[
			"writes every setting after a reset",
			"font-size = 20\nbackground = #000000",
			["", "font-size=13;theme=YEN"],
			"font-size = 13\ntheme = YEN",
		],
		[
			"removes the colors that would hide a new theme",
			"theme = Nord\nbackground = #000000\nfont-size = 20",
			["font-size=20;theme=Nord", "font-size=20;theme=YEN"],
			"theme = YEN\nfont-size = 20",
		],
		[
			"removes what belongs to a removed background image",
			"background-image = /tmp/a.png\nbackground-image-fit = contain\nfont-size = 20",
			["background-image=x;font-size=20", "background-image;font-size=20"],
			"font-size = 20",
		],
		[
			"reads a comment to its line feed",
			`${comments}font-size = 20\n`,
			["font-size=20", "font-size=16"],
			`${comments}font-size = 16\n`,
		],
		[
			"adds no blank lines to a file with Windows line ends",
			"# mine\r\nfont-size = 20\r\n",
			["font-size=20", "font-size=16"],
			"# mine\nfont-size = 16\n",
		],
	])("%s", (_name, before, [loaded, now], after) => {
		const { path } = folder();
		writeFileSync(path, before);
		expect(save(path, loaded as string, now as string)).toBe("written");
		expect(text(path)).toBe(after);
	});

	// `LineIterator` and `parse` in the engine's cli/args.zig.
	test("reads each line as the engine does", () => {
		const lines = {
			'font-family = "Fira Code"': "[font-family][Fira Code]",
			'  theme="Nord" ': "[theme][Nord]",
			"theme = 'Nord'": "[theme]['Nord']",
			'title = "': '[title]["]',
			'font-family = ""': "[font-family][]",
			"font-family =": "[font-family][]",
			"keybind = ctrl+a=text:x": "[keybind][ctrl+a=text:x]",
			"font-size": "none",
			"# font-size = 1": "none",
		};
		const read = run("entries", ...Object.keys(lines)).split("\n");
		expect(
			Object.fromEntries(Object.keys(lines).map((line, i) => [line, read[i]])),
		).toEqual(lines);
	});
});

describe("the theme line at launch", () => {
	const own = "theme = Mine\nfont-size = 15\n";
	const themes = ({ own }: Folder) => join(own, "themes");

	test.each([
		[
			"stays when the themes folder is a link with no target",
			own,
			(at: Folder) => {
				mkdirSync(at.own);
				symlinkSync("/nowhere/themes", themes(at));
			},
			own,
		],
		[
			"stays when the folder above it is a link with no target",
			own,
			(at: Folder) => symlinkSync("/nowhere/yen", at.own),
			own,
		],
		[
			"stays when the theme file is a link with no target",
			own,
			(at: Folder) => {
				mkdirSync(themes(at), { recursive: true });
				symlinkSync("/nowhere/Mine", join(themes(at), "Mine"));
			},
			own,
		],
		[
			"is replaced when the theme is gone, and a comment ends at its line feed",
			`theme = Mine\n${comments}`,
			(at: Folder) => mkdirSync(themes(at), { recursive: true }),
			`theme = YEN\n${comments}`,
		],
		[
			"never names a default theme that the build does not ship",
			"font-size = 15\n",
			(at: Folder) => {
				symlinkSync("/nowhere/yen", at.own);
				at.shipped = "/nowhere";
			},
			"font-size = 15\n",
		],
	])("%s", (_name, before, setUp, after) => {
		const at = folder();
		writeFileSync(at.path, before);
		setUp(at);
		launch(at);
		expect(text(at.path)).toBe(after);
	});
});

describe("a config.yen that YEN must not replace", () => {
	/** Each writer, as [name, run]. */
	const writers: [string, (at: Folder) => string][] = [
		["a Settings change", ({ path }) => save(path, "", "font-size=16")],
		["a launch", launch],
	];

	test.each(writers)("one that cannot be read, by %s", (_name, write) => {
		const latin = new Uint8Array([0x23, 0xe9, 0x0a, 0x61, 0x3d, 0x62]);
		const at = folder();
		writeFileSync(at.path, latin);
		expect(write(at)).toMatch(/^(left|failed: Could not read config\.yen)/);
		expect(new Uint8Array(readFileSync(at.path))).toEqual(latin);

		writeFileSync(at.path, "font-size = 20");
		chmodSync(at.path, 0o000);
		expect(write(at)).toMatch(/^(left|failed: Could not read config\.yen)/);
		chmodSync(at.path, 0o600);
		expect(text(at.path)).toBe("font-size = 20");
	});

	test.each(writers)("one the user made read-only, by %s", (_name, write) => {
		const at = folder();
		writeFileSync(at.path, "font-size = 20");
		chmodSync(at.path, 0o444);
		expect(statSync(at.path).mode & 0o777).toBe(0o444);
		const link = `${at.path}-link`;
		symlinkSync(at.path, link);
		for (const path of [at.path, link])
			expect(write({ ...at, path })).not.toBe("written");
		expect(text(at.path)).toBe("font-size = 20");
		expect(statSync(at.path).mode & 0o777).toBe(0o444);
	});

	test.each([
		...writers,
		["a failed reset", ({ path }: Folder) => run("reset", path, "failed")],
	] as typeof writers)("a link whose target is away, by %s", (_name, write) => {
		const at = folder();
		symlinkSync("dotfiles/config.yen", at.path);
		expect(write(at)).not.toBe("written");
		expect(lstatSync(at.path).isSymbolicLink()).toBe(true);
		expect(existsSync(join(at.path, "../dotfiles"))).toBe(false);
	});
});

describe("a config.yen that YEN writes", () => {
	const writers: [string, (at: Folder) => string, string][] = [
		[
			"a Settings change",
			({ path }) => save(path, "", "theme=YEN"),
			"theme = YEN",
		],
		["a launch", launch, "theme = YEN"],
	];

	test.each(writers)("stays a link after %s", (_name, write, line) => {
		const at = folder();
		const target = `${at.path}-target`;
		writeFileSync(target, "theme = Gone");
		symlinkSync(target, at.path);
		expect(write(at)).toBe("written");
		expect(lstatSync(at.path).isSymbolicLink()).toBe(true);
		expect(text(target)).toBe(line);
	});

	test.each(writers)(
		"is made for its owner alone by %s",
		(_name, write, line) => {
			const at = folder();
			const path = join(at.own, "config.yen");
			expect(write({ ...at, path })).toBe("written");
			expect(text(path).trim()).toBe(line);
			expect(statSync(path).mode & 0o777).toBe(0o600);
			expect(statSync(at.own).mode & 0o777).toBe(0o700);
		},
	);

	test("has its old text again after a reset that failed, or is gone when there was none", () => {
		const { path } = folder();
		run("reset", path, "written");
		expect(existsSync(path)).toBe(false);
		writeFileSync(path, "font-size = 20");
		run("reset", path, "written");
		expect(text(path)).toBe("font-size = 20");
	});
});
