import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
	chmodSync,
	lstatSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	statSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Builds the config document Settings writes with, and drives it against real
// files: a write changes only what the panel changed, a file Settings cannot
// read is never replaced, and a linked config stays a link.

const source = join(
	process.cwd(),
	"yen-terminal/overlays/macos/Sources/Features/Settings/ManagedConfigDocument.swift",
);
const root = mkdtempSync(join(tmpdir(), "yen-settings-config-"));
const binary = join(root, "config");
afterAll(() => rmSync(root, { recursive: true, force: true }));

const driver = `
import Foundation

typealias Entry = ManagedConfigDocument.Entry
let arguments = CommandLine.arguments
let path = arguments[2]

/// \`key=value;key=value\` per setting; \`key\` alone is a setting with no line.
func settings(_ text: String) -> [String: [Entry]] {
    var values: [String: [Entry]] = [:]
    for part in text.split(separator: ";") {
        let pair = part.split(separator: "=", maxSplits: 1).map(String.init)
        values[pair[0]] = pair.count == 2 ? [Entry(key: pair[0], value: pair[1])] : []
    }
    return values
}

switch arguments[1] {
case "entry":
    let entry = ManagedConfigDocument.entry(from: path)
    print(entry.map { "[\\($0.key)][\\($0.value)]" } ?? "none")
case "save":
    let saved = settings(arguments[3])
    let now = settings(arguments[4])
    let document = ManagedConfigDocument(
        settings: now.keys.sorted().flatMap { now[$0]! },
        hasSelectedTheme: !(now["theme"] ?? []).isEmpty,
        hasBackgroundImage: !(now["background-image"] ?? []).isEmpty,
        unchangedKeys: ManagedConfigDocument.unchangedKeys(since: saved, now: now)
    )
    do {
        let lines = ManagedConfigDocument.lines(of: try ManagedConfigFile.read(path) ?? "")
        let merged = document.merged(intoExistingLines: lines).joined(separator: "\\n")
        try ManagedConfigFile.write(merged, to: path)
        print("written")
    } catch {
        print("failed: \\(error.localizedDescription)")
    }
default: fatalError()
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
			"-module-cache-path",
			join(root, "modules"),
			"-o",
			binary,
			source,
			main,
		],
		{ encoding: "utf8" },
	);
	expect(built.status, built.stderr).toBe(0);
}, 300_000);

function run(...args: string[]): string {
	const ran = spawnSync(binary, args, { encoding: "utf8" });
	expect(ran.status, ran.stderr).toBe(0);
	return ran.stdout.trim();
}

let next = 0;
const file = (contents: string | Uint8Array): string => {
	const path = join(root, `config-${next++}.yen`);
	writeFileSync(path, contents);
	return path;
};
const text = (path: string) => readFileSync(path, "utf8");

describe("a Settings write", () => {
	test("replaces the changed setting and leaves every other line alone", () => {
		const path = file(
			[
				"# mine",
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
				"",
			].join("\n"),
		);
		const before = text(path);
		const loaded =
			"font-size=14;cursor-style=block;theme=Nord;background-image=x;scrollbar=system";
		expect(
			run(
				"save",
				path,
				loaded,
				loaded.replace("scrollbar=system", "scrollbar=never"),
			),
		).toBe("written");
		expect(text(path)).toBe(
			before.replace("scrollbar = system", "scrollbar = never"),
		);
	});

	test("keeps every line of a key it does not write", () => {
		// The engine uses the last line, so a dropped one changes the setting.
		const path = file(
			[
				"shell-integration-features = sudo",
				"font-size = 12",
				"shell-integration-features = cursor",
				"",
			].join("\n"),
		);
		expect(run("save", path, "font-size=12", "font-size=14")).toBe("written");
		expect(text(path)).toBe(
			[
				"shell-integration-features = sudo",
				"font-size = 14",
				"shell-integration-features = cursor",
				"",
			].join("\n"),
		);
	});

	test("adds only the changed setting to a file that lacks both", () => {
		const path = file("# mine\n");
		run(
			"save",
			path,
			"font-size=13;scrollbar=system",
			"font-size=13;scrollbar=never",
		);
		expect(text(path)).toBe("# mine\n\nscrollbar = never");
	});

	test("writes a forced key even when nothing else about it changed", () => {
		const path = file("window-save-state = never\nfont-size = 20");
		const values = "window-save-state=always;font-size=20";
		run("save", path, values, values);
		expect(text(path)).toBe("window-save-state = always\nfont-size = 20");
	});

	test("keeps an outside change to a setting the panel did not touch", () => {
		const path = file("font-size = 20\nscrollbar = system");
		run(
			"save",
			path,
			"font-size=13;scrollbar=system",
			"font-size=13;scrollbar=never",
		);
		expect(text(path)).toBe("font-size = 20\nscrollbar = never");
	});

	test("writes every setting when nothing was read, as after a reset", () => {
		const path = file("font-size = 20\nbackground = #000000");
		run("save", path, "", "font-size=13;theme=YEN");
		expect(text(path)).toBe("font-size = 13\ntheme = YEN");
	});

	test("a new theme removes the colors that would hide it", () => {
		const path = file("theme = Nord\nbackground = #000000\nfont-size = 20");
		run("save", path, "font-size=20;theme=Nord", "font-size=20;theme=YEN");
		expect(text(path)).toBe("theme = YEN\nfont-size = 20");
	});

	test("removing the background image removes its companion keys", () => {
		const path = file(
			"background-image = /tmp/a.png\nbackground-image-fit = contain\nfont-size = 20",
		);
		run(
			"save",
			path,
			"background-image=x;font-size=20",
			"background-image;font-size=20",
		);
		expect(text(path)).toBe("font-size = 20");
	});

	test("never replaces a file it cannot read", () => {
		const latin = new Uint8Array([0x23, 0xe9, 0x0a, 0x61, 0x3d, 0x62]);
		const path = file(latin);
		expect(run("save", path, "", "font-size=13")).toStartWith(
			"failed: Could not read config-",
		);
		expect(new Uint8Array(readFileSync(path))).toEqual(latin);

		const locked = file("theme = Nord");
		chmodSync(locked, 0o000);
		expect(run("save", locked, "", "font-size=13")).toStartWith("failed: ");
		chmodSync(locked, 0o600);
		expect(text(locked)).toBe("theme = Nord");
	});

	test("never writes a file the user made read-only", () => {
		const path = file("font-size = 20");
		const link = join(root, "linked-read-only.yen");
		symlinkSync(path, link);
		chmodSync(path, 0o444);
		for (const name of [path, link]) {
			expect(run("save", name, "font-size=20", "font-size=16")).toStartWith(
				"failed: You don’t have permission",
			);
		}
		expect(text(path)).toBe("font-size = 20");
		expect(statSync(path).mode & 0o777).toBe(0o444);
	});

	test("writes through a link and keeps the link", () => {
		const target = file("font-size = 20");
		const link = join(root, "linked.yen");
		symlinkSync(target, link);
		run("save", link, "font-size=20", "font-size=16");
		expect(lstatSync(link).isSymbolicLink()).toBe(true);
		expect(text(target)).toBe("font-size = 16");
	});

	test("creates a missing file only its owner can read", () => {
		const path = join(root, "fresh", "config.yen");
		run("save", path, "", "font-size=16");
		expect(text(path)).toBe("\nfont-size = 16");
		expect(statSync(path).mode & 0o777).toBe(0o600);
	});

	test("keeps a comment that holds a separator the engine does not end a line at", () => {
		const note = ["\u2028", "\u0085", "\f", "\v", "\r"]
			.map((separator) => `# sizes${separator}font-size = 40\n`)
			.join("");
		const path = file(`${note}font-size = 20\n`);
		run("save", path, "font-size=20", "font-size=16");
		expect(text(path)).toBe(`${note}font-size = 16\n`);
	});

	test("adds no blank lines to a file with Windows line ends", () => {
		const path = file("# mine\r\nfont-size = 20\r\n");
		run("save", path, "font-size=20", "font-size=16");
		expect(text(path)).toBe("# mine\nfont-size = 16\n");
	});
});

describe("a config line", () => {
	// `LineIterator` and `parse` in the engine's `cli/args.zig`.
	test.each([
		['font-family = "Fira Code"', "[font-family][Fira Code]"],
		['  theme="Nord" ', "[theme][Nord]"],
		["theme = 'Nord'", "[theme]['Nord']"],
		['title = "', '[title]["]'],
		['font-family = ""', "[font-family][]"],
		["font-family =", "[font-family][]"],
		["keybind = ctrl+a=text:x", "[keybind][ctrl+a=text:x]"],
		["font-size", "none"],
		["# font-size = 1", "none"],
	])("%s reads as the engine reads it", (line, expected) => {
		expect(run("entry", line)).toBe(expected);
	});
});
