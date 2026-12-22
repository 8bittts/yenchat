import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
	copyFileSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	renameSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { normalizeThemeContent } from "../scripts/theme-contrast.js";
import engineShare from "../yen-app/engine-share.json";

// `theme = <name>` works for every theme Ghostty bundles at the engine pin,
// while Settings and the public counts keep the curated set.
const repoRoot = process.cwd();
const customizations = join(repoRoot, "yen-terminal/customizations");
const settings = join(
	repoRoot,
	"yen-terminal/overlays/macos/Sources/Features/Settings",
);

/** The names Ghostty bundles, from the engine artifact both pipelines read. */
const UPSTREAM = engineShare.files
	.map((file) => /^yen\/themes\/(.+)$/.exec(file.path)?.[1])
	.filter((name): name is string => name !== undefined);
/** The one name a bundle path must not carry, and the name it ships under. */
const ENGINE_THEME = "Ghostty Default Style Dark";
const SHIPPED_ENGINE_THEME = "YEN Default Style Dark";

const ACCENTED = "Monet — Nymphéas".normalize("NFC");

const CURATED = readFileSync(
	join(customizations, "theme-curated-manifest.txt"),
	"utf8",
)
	.split("\n")
	.map((line) => line.trim())
	.filter((line) => line && !line.startsWith("#"));
const CUSTOM = readdirSync(join(customizations, "themes"));

/** The decomposed form of a name: the one an HFS+ image and macOS tar write. */
const shippedName = (name: string) =>
	(name === ENGINE_THEME ? SHIPPED_ENGINE_THEME : name).normalize("NFD");
/** A theme whose text color fails YEN's contrast floor, so a normalized copy differs from it. */
const themeText = (name: string) =>
	`# ${name}\nbackground = #202020\nforeground = #303030\ncursor-color = #303030\ncursor-text = #202020\nselection-background = #222222\nselection-foreground = #232323\n`;

interface Fixture {
	root: string;
	upstream: string;
	resources: string;
	bundle: () => { status: number | null; output: string };
	verify: () => { status: number | null; output: string };
}

function createFixture(names: string[]): Fixture {
	const root = mkdtempSync(join(tmpdir(), "yen-bundled-themes-"));
	const terminal = join(root, "yen-terminal");
	const upstream = join(terminal, "ghostty/zig-out/share/yen/themes");
	const resources = join(root, "YEN.app/Contents/Resources");
	mkdirSync(upstream, { recursive: true });
	mkdirSync(join(terminal, "customizations/icons"), { recursive: true });
	writeFileSync(join(terminal, "customizations/icons/Yen.icns"), "icon");
	for (const name of names) {
		writeFileSync(join(upstream, name), themeText(name));
	}
	mkdirSync(resources, { recursive: true });
	const run = (command: string, args: string[]) => {
		const result = spawnSync(command, args, {
			encoding: "utf8",
			env: {
				HOME: root,
				NODE_ENV: "test",
				PATH: process.env.PATH ?? "",
				TMPDIR: root,
			},
		});
		return {
			status: result.status,
			output: `${result.stdout}${result.stderr}`,
		};
	};
	return {
		root,
		upstream,
		resources,
		bundle: () =>
			run("/bin/bash", [
				"-c",
				'set -e; PROJECT_ROOT="$1"; CUSTOMIZATIONS_DIR="$1/yen-terminal/customizations"; YEN_TERMINAL_DIR="$2/yen-terminal"; APP_PATH="$2/YEN.app"; source "$1/scripts/lib/bundle-resource-phases/01-themes.sh"; echo phase-complete',
				"bundle",
				repoRoot,
				root,
			]),
		verify: () =>
			run("python3", [
				join(repoRoot, "scripts/lib/verify-bundled-themes.py"),
				join(resources, "yen/themes"),
				upstream,
				join(customizations, "themes"),
				join(resources, "yen/theme-curated-manifest.txt"),
			]),
	};
}

describe("the bundled themes", () => {
	let full: Fixture;
	const themes = () => join(full.resources, "yen/themes");

	beforeAll(() => {
		full = createFixture(UPSTREAM);
		const { status, output } = full.bundle();
		expect(status, output).toBe(0);
		expect(output).toContain("phase-complete");
	}, 120_000);
	afterAll(() => rmSync(full.root, { force: true, recursive: true }));

	test("hold every theme Ghostty bundles and YEN's own, and nothing else", () => {
		expect(UPSTREAM.length).toBeGreaterThan(1000);
		expect(UPSTREAM).toContain(ENGINE_THEME);
		const expected = new Set([...UPSTREAM.map(shippedName), ...CUSTOM]);

		expect(readdirSync(themes()).sort()).toEqual([...expected].sort());
	});

	test("keep the upstream bytes of a theme outside the curated set", () => {
		const others = UPSTREAM.filter((name) => !CURATED.includes(name));
		expect(others.length).toBeGreaterThan(1000);
		for (const name of others) {
			expect(
				readFileSync(join(themes(), shippedName(name)), "utf8"),
				name,
			).toBe(themeText(name));
		}
	});

	test("keep YEN's contrast floor for the curated set", () => {
		const upstreamCurated = CURATED.filter((name) => !CUSTOM.includes(name));
		expect(upstreamCurated.length).toBeGreaterThan(0);
		for (const name of upstreamCurated) {
			const text = readFileSync(join(themes(), name), "utf8");
			expect(text, name).toContain(`# ${name}`);
			expect(text, name).not.toContain("foreground = #303030\ncursor");
		}
	});

	test("leave the picker's manifest as the curated list", () => {
		expect(
			readFileSync(
				join(full.resources, "yen/theme-curated-manifest.txt"),
				"utf8",
			),
		).toBe(
			readFileSync(join(customizations, "theme-curated-manifest.txt"), "utf8"),
		);
	});

	test("keep the app's signature in an archive, which decomposes their names", () => {
		const accented = UPSTREAM.filter((n) => n !== n.normalize("NFD"));
		expect(accented.length).toBeGreaterThan(5);
		const app = join(full.root, "YEN.app");
		const out = join(full.root, "unpacked");
		mkdirSync(join(app, "Contents/MacOS"), { recursive: true });
		mkdirSync(out);
		copyFileSync("/usr/bin/true", join(app, "Contents/MacOS/yen"));
		writeFileSync(
			join(app, "Contents/Info.plist"),
			'<?xml version="1.0" encoding="UTF-8"?>\n<plist version="1.0"><dict><key>CFBundleExecutable</key><string>yen</string><key>CFBundleIdentifier</key><string>com.example.themes</string><key>CFBundlePackageType</key><string>APPL</string></dict></plist>\n',
		);
		const tar = join(full.root, "app.tar");
		const said = [
			["/usr/bin/codesign", "--force", "--sign", "-", app],
			[
				"/usr/bin/tar",
				"--no-mac-metadata",
				"-cf",
				tar,
				"-C",
				full.root,
				"YEN.app",
			],
			["/usr/bin/tar", "-xf", tar, "-C", out],
			["/usr/bin/codesign", "--verify", "--strict", join(out, "YEN.app")],
		].map(([command = "", ...args]) => {
			const step = spawnSync(command, args, { encoding: "utf8" });
			return `${step.status} ${step.status === 0 ? "" : step.stderr}`.trim();
		});

		expect(said).toEqual(["0", "0", "0", "0"]);
		// The name opens as a person types it.
		for (const name of accented)
			expect(readFileSync(join(themes(), name), "utf8")).toBe(themeText(name));
	});

	test("pass the release gate, which counts both sources", () => {
		const { status, output } = full.verify();

		expect(status, output).toBe(0);
		expect(output).toContain(
			`Verified bundled themes: ${UPSTREAM.length + CUSTOM.length} (${UPSTREAM.length} upstream, ${CUSTOM.length} YEN, ${CURATED.length} curated).`,
		);
	});
});

describe("the bundling phase", () => {
	test("fails when the engine's theme folder is missing or lacks a curated theme", () => {
		const fixture = createFixture(UPSTREAM.slice(0, 5));
		try {
			const few = fixture.bundle();
			expect(few.status).toBe(1);
			expect(few.output).toContain("curated theme manifest references missing");

			rmSync(fixture.upstream, { recursive: true });
			const none = fixture.bundle();
			expect(none.status).toBe(1);
			expect(none.output).toContain("ERROR: upstream themes missing");
		} finally {
			rmSync(fixture.root, { force: true, recursive: true });
		}
	});
});

describe("the release gate for bundled themes", () => {
	const names = [
		...CURATED.filter((name) => !CUSTOM.includes(name)),
		ENGINE_THEME,
		"Witches' Brew",
		"Zenburn",
		ACCENTED,
	];

	/** Bundles a small set, applies one change, and returns what the gate says. */
	function gateAfter(change: (fixture: Fixture, themes: string) => void) {
		const fixture = createFixture(names);
		try {
			const bundled = fixture.bundle();
			expect(bundled.status, bundled.output).toBe(0);
			expect(fixture.verify().status).toBe(0);
			change(fixture, join(fixture.resources, "yen/themes"));
			return fixture.verify();
		} finally {
			rmSync(fixture.root, { force: true, recursive: true });
		}
	}

	const failures: [
		string,
		(fixture: Fixture, themes: string) => void,
		string,
	][] = [
		[
			"an upstream theme is missing",
			(_, themes) => rmSync(join(themes, "Zenburn")),
			"ERROR: theme missing from the bundle: Zenburn",
		],
		[
			"the renamed engine theme is missing",
			(_, themes) => rmSync(join(themes, SHIPPED_ENGINE_THEME)),
			`ERROR: theme missing from the bundle: ${SHIPPED_ENGINE_THEME}`,
		],
		[
			"a YEN theme is missing",
			(_, themes) => rmSync(join(themes, "CutePretzel")),
			"ERROR: theme missing from the bundle: CutePretzel",
		],
		[
			"a theme outside the curated set has other bytes",
			(_, themes) => writeFileSync(join(themes, "Zenburn"), "changed"),
			"ERROR: theme differs from its upstream file: Zenburn",
		],
		[
			"a name is composed, which breaks the signature in a disk image",
			(_, themes) => {
				const held = join(themes, ACCENTED.normalize("NFD"));
				renameSync(held, join(themes, "moved"));
				renameSync(join(themes, "moved"), join(themes, ACCENTED));
			},
			`ERROR: theme from no known source: ${ACCENTED}`,
		],
		[
			"a curated theme is empty",
			(_, themes) => writeFileSync(join(themes, "Nord"), ""),
			"ERROR: theme is empty: Nord",
		],
		[
			"a curated theme has a malformed color",
			(_, themes) =>
				writeFileSync(
					join(themes, "Nord"),
					themeText("Nord").replace("#202020", "#2020"),
				),
			"ERROR: theme line is no color setting: Nord: background = #2020",
		],
		[
			"a YEN theme has a line that is no setting",
			(_, themes) =>
				writeFileSync(
					join(themes, "CutePretzel"),
					`${themeText("CutePretzel")}palette = 16=#102030x\n`,
				),
			"ERROR: theme line is no color setting: CutePretzel: palette = 16=#102030x",
		],
		[
			"a curated theme sets nothing",
			(_, themes) => writeFileSync(join(themes, "Nord"), "# Nord\n"),
			"ERROR: theme sets no color: Nord",
		],
		[
			"the bundle holds a theme from neither source",
			(_, themes) => writeFileSync(join(themes, "Stray"), "x"),
			"ERROR: theme from no known source: Stray",
		],
		[
			"the upstream folder is empty",
			(fixture) => {
				rmSync(fixture.upstream, { recursive: true });
				mkdirSync(fixture.upstream);
			},
			"ERROR: no upstream theme to check",
		],
		[
			"the upstream folder is missing",
			(fixture) => rmSync(fixture.upstream, { recursive: true }),
			"ERROR: theme folder missing",
		],
		[
			"a curated name has no theme",
			(fixture) =>
				writeFileSync(
					join(fixture.resources, "yen/theme-curated-manifest.txt"),
					"YEN\nGone\n",
				),
			"ERROR: curated theme from no known source: Gone",
		],
		[
			"the curated manifest is empty",
			(fixture) =>
				writeFileSync(
					join(fixture.resources, "yen/theme-curated-manifest.txt"),
					"# none\n",
				),
			"ERROR: no curated theme to check",
		],
	];
	for (const [name, change, message] of failures) {
		test(`fails when ${name}`, () => {
			const { status, output } = gateAfter(change);

			expect(status, output).toBe(1);
			expect(output).toContain(message);
		});
	}

	test("takes a curated name in either spelling", () => {
		for (const form of ["NFC", "NFD"] as const) {
			const { status, output } = gateAfter((fixture, themes) => {
				const manifest = join(
					fixture.resources,
					"yen/theme-curated-manifest.txt",
				);
				writeFileSync(
					manifest,
					`${readFileSync(manifest, "utf8")}${ACCENTED.normalize(form)}\n`,
				);
				// Only a curated copy may have other bytes than the upstream file.
				writeFileSync(
					join(themes, ACCENTED),
					themeText(ACCENTED).replace("#303030", "#f0f0f0"),
				);
			});
			expect(status, output).toBe(0);
		}
	});

	test("runs on the built app in the post-build gate", () => {
		const gate = readFileSync(
			join(repoRoot, "scripts/05-detect-failures.sh"),
			"utf8",
		);

		expect(gate).toMatch(
			/if ! THEME_CHECK=\$\(python3 "\$REPO_ROOT\/scripts\/lib\/verify-bundled-themes\.py" [\s\S]{0,400}?\); then\s+fail /,
		);
	});
});

/** Compiles the app's theme sources with a driver and runs it as a command-line program. */
function runThemes(root: string, driver: string): string[] {
	const main = join(root, "main.swift");
	writeFileSync(
		main,
		`import Foundation
import SwiftUI

// What the theme sources ask of the settings model.
enum SettingsController {
    static let themeColorKeys = ManagedConfigDocument.themeColorKeys
    static func configEntry(from line: String) -> ManagedConfigDocument.Entry? { ManagedConfigDocument.entry(from: line) }
    static func configKey(from line: String) -> String? { ManagedConfigDocument.key(from: line) }
    static func resolveConfigPath(environment: [String: String], homeDirectory: String, bundleIdentifier: String) -> String { "" }
}
// A preview's ANSI colors, which no check here reads.
enum SettingsStudioPalette {
    static let fallback: [Color] = []
    static func parse(contents: String) -> [Color] { [] }
}
${driver}`,
	);
	const binary = join(root, "themes");
	const built = spawnSync(
		"/usr/bin/xcrun",
		[
			"swiftc",
			"-swift-version",
			"5",
			"-module-cache-path",
			join(root, "modules"),
			"-o",
			binary,
			...[
				"ThemeConfigRepair.swift",
				"ManagedConfigDocument.swift",
				"SettingsThemeCatalog.swift",
				"SettingsThemeConfigText.swift",
				"ThemeInfo.swift",
				"../../Helpers/Color+HexParsing.swift",
				"../../Helpers/YENBrandColor.swift",
			].map((file) => join(settings, file)),
			main,
		],
		{ encoding: "utf8" },
	);
	expect(built.status, built.stderr).toBe(0);
	const ran = spawnSync(binary, [], { encoding: "utf8", timeout: 60_000 });
	expect(ran.status, `${ran.stdout}${ran.stderr}`).toBe(0);
	return ran.stdout.trim().split("\n");
}
describe("the app with every theme bundled", () => {
	test("lists the curated set, resolves every other theme, and points the engine theme's Ghostty name at its file", () => {
		const root = mkdtempSync(join(tmpdir(), "yen-theme-sources-"));
		try {
			const bundled = join(root, "bundled");
			mkdirSync(bundled);
			mkdirSync(join(root, "user"));
			for (const name of ["Nord", "Zenburn", "YEN", SHIPPED_ENGINE_THEME]) {
				writeFileSync(join(bundled, name), themeText(name));
			}
			writeFileSync(join(root, "manifest"), "Nord\nYEN\n");
			writeFileSync(join(root, "tags"), "Nord|dark\nYEN|dark\n");
			const at = (name: string) => JSON.stringify(join(root, name));

			const lines = runThemes(
				root,
				`
let snapshot = SettingsThemeCatalog.buildSnapshot(
    userThemesDirectory: ${at("user")},
    themesDirectory: ${at("bundled")},
    bundledThemeManifestPath: ${at("manifest")},
    bundledThemeTagsPath: ${at("tags")}
)
print("picker", snapshot.visibleThemes.map(\\.name).joined(separator: ","))
for name in ["Zenburn", "Nord", "Absent"] {
    print("active", name, SettingsThemeCatalog.resolveThemeInfo(named: name, in: snapshot)?.configReference ?? "none")
}

func repair(_ text: String, _ themes: Set<String> = ["YEN", "Nord", "Zenburn", "${SHIPPED_ENGINE_THEME}"]) {
    let repaired = ThemeConfigRepair.repairedContents(
        text, themeResolves: { themes.contains($0) }, otherConfigFilesExist: false)
    print("config", (repaired ?? "unchanged").replacingOccurrences(of: "\\n", with: "|"))
}
repair("theme = Zenburn")
repair("theme = ${ENGINE_THEME}")
repair("font-size = 15\\ntheme = \\"${ENGINE_THEME}\\"\\ntitle = x")
repair("theme = light:Nord,dark:${ENGINE_THEME}")
repair("theme = dark:${ENGINE_THEME},light:Nord")
repair("theme = ${ENGINE_THEME}", ["YEN", "${ENGINE_THEME}", "${SHIPPED_ENGINE_THEME}"])
repair("# theme = ${ENGINE_THEME}\\ntheme = Nord")
repair("theme = ${ENGINE_THEME} 2,Nord")
repair("theme = ${ENGINE_THEME}", ["YEN"])
`,
			);

			expect(lines).toEqual([
				"picker YEN,Nord",
				"active Zenburn Zenburn",
				"active Nord Nord",
				"active Absent none",
				"config unchanged",
				`config theme = ${SHIPPED_ENGINE_THEME}`,
				`config font-size = 15|theme = ${SHIPPED_ENGINE_THEME}|title = x`,
				`config theme = light:Nord,dark:${SHIPPED_ENGINE_THEME}`,
				`config theme = dark:${SHIPPED_ENGINE_THEME},light:Nord`,
				// A user's own theme file with that name wins.
				"config unchanged",
				"config unchanged",
				"config unchanged",
				// A build without the file falls back to the default, as for any other name.
				"config theme = YEN",
			]);
		} finally {
			rmSync(root, { force: true, recursive: true });
		}
	}, 180_000);
});

describe("the folder of the user's own themes", () => {
	// The engine opens a named theme from $XDG_CONFIG_HOME/yen/themes first, and
	// from ~/.config/yen/themes when the variable is unset or empty (xdg.zig).
	test("is the one the engine opens a named theme from", () => {
		const root = mkdtempSync(join(tmpdir(), "yen-theme-folder-"));
		try {
			const lines = runThemes(
				root,
				`
for value in [nil, "", "/xdg"] as [String?] {
    let environment = value.map { ["XDG_CONFIG_HOME": $0] } ?? [:]
    print(ThemeCatalogPaths.live(
        processEnvironment: environment, homeDirectory: "/home", resourcePath: "/app"
    ).userThemesDirectory)
}
`,
			);
			expect(lines).toEqual([
				"/home/.config/yen/themes",
				"/home/.config/yen/themes",
				"/xdg/yen/themes",
			]);
		} finally {
			rmSync(root, { force: true, recursive: true });
		}
	}, 180_000);
});

describe("an accented theme name in either spelling", () => {
	test("finds, selects and previews the theme, and the config keeps it", () => {
		const root = mkdtempSync(join(tmpdir(), "yen-theme-spelling-"));
		try {
			const own = "Été".normalize("NFC");
			for (const dir of ["bundled", "user", "support"])
				mkdirSync(join(root, dir));
			for (const name of ["YEN", ACCENTED.normalize("NFD")])
				writeFileSync(join(root, "bundled", name), themeText(name));
			writeFileSync(join(root, "user", own), themeText(own));
			// The manifest holds the composed name and the bundle the decomposed one.
			writeFileSync(join(root, "manifest"), `YEN\n${ACCENTED}\n`);
			writeFileSync(join(root, "tags"), `YEN|dark\n${ACCENTED}|light\n`);
			const at = (name: string) => JSON.stringify(join(root, name));
			const scalars = (text: string) =>
				`"${[...text].map((c) => `\\u{${c.codePointAt(0)?.toString(16)}}`).join("")}"`;

			const lines = runThemes(
				root,
				`
let snapshot = SettingsThemeCatalog.buildSnapshot(
    userThemesDirectory: ${at("user")},
    themesDirectory: ${at("bundled")},
    bundledThemeManifestPath: ${at("manifest")},
    bundledThemeTagsPath: ${at("tags")}
)
print("picker", snapshot.visibleThemes.count)
let repair = ThemeConfigRepair.Environment(
    configPath: ${at("support/config.yen")},
    userThemesDirectory: ${at("user")},
    bundledThemesDirectory: ${at("bundled")},
    otherConfigPaths: []
)
for (id, name) in [
    ("bundled-composed", ${scalars(ACCENTED.normalize("NFC"))}),
    ("bundled-decomposed", ${scalars(ACCENTED.normalize("NFD"))}),
    ("user-composed", ${scalars(own.normalize("NFC"))}),
    ("user-decomposed", ${scalars(own.normalize("NFD"))}),
] {
    let config = "font-size = 15\\ntheme = \\(name)\\n"
    try! config.write(toFile: repair.configPath, atomically: true, encoding: .utf8)
    let rewritten = ThemeConfigRepair.repairConfigFile(in: repair)
    let kept = FileManager.default.contents(atPath: repair.configPath) == Data(config.utf8)
    let selected = SettingsController.extractThemeName(from: config)
    let info = SettingsThemeCatalog.resolveThemeInfo(named: selected, in: snapshot)
    let shown = snapshot.visibleThemes.filter {
        SettingsController.themeSelectionMatches(selectedTheme: selected, catalogThemeName: $0.name)
    }
    let reference = info?.configReference ?? ""
    let applied = SettingsController.configByApplyingTheme(reference, to: config)
    print(id, "rewritten", rewritten, "kept", kept, "selected", shown.count, "same", shown.first?.path == info?.path,
          "tags", info?.tags.sorted() ?? ["none"], "opens", FileManager.default.contents(atPath: info?.path ?? "") != nil,
          "lines", applied.components(separatedBy: "theme = ").count - 1)
}
`,
			);

			const found = (id: string, tags: string) =>
				`${id} rewritten false kept true selected 1 same true tags ${tags} opens true lines 1`;
			expect(lines).toEqual([
				"picker 3",
				found("bundled-composed", '["light"]'),
				found("bundled-decomposed", '["light"]'),
				found("user-composed", "[]"),
				found("user-decomposed", "[]"),
			]);
		} finally {
			rmSync(root, { force: true, recursive: true });
		}
	}, 180_000);
});

describe("YEN's own themes", () => {
	test("normalize to readable contrast roles", () => {
		expect([...CUSTOM].sort()).toEqual([
			"CutePretzel",
			"Retro Terminal",
			"YEN",
		]);
		for (const name of CUSTOM) {
			expect(CURATED).toContain(name);
			const { audit } = normalizeThemeContent(
				readFileSync(join(customizations, "themes", name), "utf8"),
			);
			expect(audit.foregroundRatio, name).toBeGreaterThanOrEqual(4.5);
			expect(audit.cursorRatio, name).toBeGreaterThanOrEqual(3);
			expect(audit.cursorTextRatio, name).toBeGreaterThanOrEqual(3);
			expect(audit.selectionTextRatio, name).toBeGreaterThanOrEqual(4.5);
			expect(audit.selectionBackgroundRatio, name).toBeGreaterThanOrEqual(3);
		}
	});
});

describe("the theme collection", () => {
	test("ships with its license notice", () => {
		const notice = readFileSync(
			join(customizations, "notices/ThirdPartyComponents.txt"),
			"utf8",
		);
		expect(notice).toContain("iTerm2 Color Schemes (bundled color themes)");
	});
});
