import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
	chmodSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	statSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Runs the shipped launch repair of the theme line. It replaces a theme that is
// gone, but not one that is only away behind a link, and it never writes a
// config the user made read-only.

const settings = join(
	process.cwd(),
	"yen-terminal/overlays/macos/Sources/Features/Settings",
);
const root = mkdtempSync(join(tmpdir(), "yen-launch-repair-"));
const binary = join(root, "launch");
afterAll(() => rmSync(root, { recursive: true, force: true }));

const driver = `
import Foundation

enum SettingsController {
    static func resolveConfigPath(
        environment: [String: String], homeDirectory: String, bundleIdentifier: String
    ) -> String { fatalError() }
}
let arguments = CommandLine.arguments
print(ThemeConfigRepair.repairConfigFile(in: .init(
    configPath: arguments[1], userThemesDirectory: arguments[2],
    bundledThemesDirectory: arguments[3], otherConfigPaths: [])))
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
			"-module-cache-path",
			join(root, "modules"),
			"-o",
			binary,
			join(settings, "ManagedConfigDocument.swift"),
			join(settings, "SettingsThemeConfigText.swift"),
			join(settings, "ThemeConfigRepair.swift"),
			main,
		],
		{ encoding: "utf8" },
	);
	expect(built.status, built.stderr).toBe(0);
}, 300_000);

let next = 0;
/** Launches with `config` after `setUp` arranged the user's own folder. */
function launch(
	config: string,
	setUp: (yen: string, path: string) => void,
	shipsDefault = true,
) {
	const folder = join(root, `case-${next++}`);
	const bundled = join(folder, "bundled");
	const yen = join(folder, "dot-config/yen");
	mkdirSync(bundled, { recursive: true });
	mkdirSync(join(folder, "dot-config"));
	if (shipsDefault) writeFileSync(join(bundled, "YEN"), "");
	const path = join(folder, "config.yen");
	writeFileSync(path, config);
	setUp(yen, path);
	const ran = spawnSync(binary, [path, join(yen, "themes"), bundled], {
		encoding: "utf8",
	});
	expect(ran.status, ran.stderr).toBe(0);
	return { path, text: readFileSync(path, "utf8") };
}

const own = "theme = Mine\nfont-size = 15\n";

describe("the theme line at launch", () => {
	test("stays when the themes folder is a link with no target", () => {
		const away = (yen: string) => {
			mkdirSync(yen);
			symlinkSync("/nowhere/themes", join(yen, "themes"));
		};
		expect(launch(own, away).text).toBe(own);
	});

	test("stays when the folder above it is a link with no target", () => {
		const away = (yen: string) => symlinkSync("/nowhere/yen", yen);
		expect(launch(own, away).text).toBe(own);
	});

	test("stays when the theme file is a link with no target", () => {
		const away = (yen: string) => {
			mkdirSync(join(yen, "themes"), { recursive: true });
			symlinkSync("/nowhere/Mine", join(yen, "themes/Mine"));
		};
		expect(launch(own, away).text).toBe(own);
	});

	test("is still replaced when the theme is gone", () => {
		const gone = (yen: string) =>
			mkdirSync(join(yen, "themes"), { recursive: true });
		expect(launch(own, gone).text).toBe("theme = YEN\nfont-size = 15\n");
	});

	test("never names a default theme that the build does not ship", () => {
		const away = (yen: string) => symlinkSync("/nowhere/yen", yen);
		expect(launch("font-size = 15\n", away, false).text).toBe(
			"font-size = 15\n",
		);
	});
});

// Only a line feed ends a line for the engine (`LineIterator` in `cli/args.zig`).
// Text after another separator in a comment is still the comment.
test.each([
	["a line separator", "\u2028"],
	["a paragraph separator", "\u2029"],
	["a next line", "\u0085"],
	["a form feed", "\f"],
	["a vertical tab", "\v"],
	["a carriage return", "\r"],
])("a repaired theme line leaves %s in a comment alone", (_name, separator) => {
	const note = `# sizes${separator}font-size = 40\n`;
	const { text } = launch(`theme = Gone\n${note}`, (yen) => mkdirSync(yen));
	expect(text).toBe(`theme = YEN\n${note}`);
});

test("a read-only config is not written at launch", () => {
	const { path, text } = launch("font-size = 15\n", (_yen, config) =>
		chmodSync(config, 0o444),
	);
	expect(text).toBe("font-size = 15\n");
	expect(statSync(path).mode & 0o777).toBe(0o444);
});
