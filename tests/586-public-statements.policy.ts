import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ManualChapters } from "@/app/docs/docs-client";

// Statements a reader of the public pages acts on, checked against the source
// that makes each one true. Each test names the statement that was wrong.

const root = join(import.meta.dir, "..");
const read = (path: string) => readFileSync(join(root, path), "utf8");
/** The manual as a reader sees it: rendered, tags out, whitespace collapsed. */
const manual = renderToStaticMarkup(createElement(ManualChapters))
	.replace(/<\/?(?:a|code|strong|span)\b[^>]*>/g, "")
	.replace(/<[^>]+>/g, " ")
	.replaceAll("&lt;", "<")
	.replaceAll("&gt;", ">")
	.replaceAll("&quot;", '"')
	.replaceAll("&#x27;", "'")
	.replaceAll("&amp;", "&")
	.replace(/\s+/g, " ");
const llms = read("public/llms.txt");
const readme = read("README.md");

/** Whether a page says something, reported without printing the whole page. */
function says(text: string, phrase: string | RegExp): boolean {
	return typeof phrase === "string" ? text.includes(phrase) : phrase.test(text);
}

describe("public statements against the 2.000 build", () => {
	test("llms.txt describes current behavior, not the version that brought it", () => {
		// A requirement on another Mac or an older build still names its version.
		const requirement =
			/YEN 1\.285 or later|YEN 1\.28[34]\b[^.]*\b(?:requires?|supports)\b|^- YEN 1\.283 supports/;
		const dated = llms
			.split("\n")
			.flatMap((line) => line.split(/(?<=[.;])\s/))
			.filter((part) => /\b1\.\d{3}\b/.test(part) && !requirement.test(part))
			.filter((part) => !part.startsWith("In 1.283, YEN’s actions in Apple"));
		expect(dated).toEqual([]);
	});

	test("the shell integration names the bash the engine leaves out", () => {
		// The engine's detectShell returns null for macOS's own /bin/bash, and a
		// login bash reads ~/.bash_profile, never ~/.bashrc.
		for (const [name, text] of [
			["manual", manual],
			["llms.txt", llms],
		] as const) {
			expect(says(text, /except macOS's own \/bin\/bash/), name).toBe(true);
			expect(
				says(text, "$YEN_RESOURCES_DIR/shell-integration/bash/yen.bash"),
				name,
			).toBe(true);
			expect(says(text, "~/.bash_profile"), name).toBe(true);
		}
		expect(
			existsSync(
				join(
					root,
					"yen-terminal/customizations/shell-integration/bash/yen-integration.bash",
				),
			),
		).toBe(true);
	});

	test("the file browser shortcut needs the same shells as y", () => {
		expect(
			says(manual, /Press Cmd \+ Shift \+ O, or type y in a bash or zsh pane/),
		).toBe(false);
		expect(
			says(manual, "In a bash or zsh pane, press Cmd + Shift + O or type y."),
		).toBe(true);
	});

	test("Enter opens and l enters, as the file browser's keymap has it", () => {
		expect(
			read("yen-terminal/customizations/yazi-config/keymap.toml"),
		).not.toMatch(/on = "<Enter>"/);
		expect(says(llms, /^- Enter — Enter a directory/m)).toBe(false);
		expect(says(llms, /^- l — Enter a directory$/m)).toBe(true);
	});

	test("speech assets install when dictation starts, not from Settings", () => {
		expect(says(manual, "Prepare missing assets in Settings")).toBe(false);
		expect(says(manual, "the first time you dictate with YEN in front")).toBe(
			true,
		);
		expect(says(llms, "the first time you dictate with YEN in front")).toBe(
			true,
		);
	});

	test("the permission list names both features that use Accessibility", () => {
		for (const [name, text] of [
			["llms.txt", llms],
			["README.md", readme],
		] as const) {
			expect(
				says(
					text,
					/Accessibility, Microphone, and Speech Recognition permissions, only if you turn on Dictation/,
				),
				name,
			).toBe(false);
			expect(
				says(
					text,
					"Accessibility also if you turn on Open Quick Terminal from Any App",
				),
				name,
			).toBe(true);
		}
		expect(
			says(
				llms,
				"The Accessibility prompt appears only when you choose the action in Settings > Dictation",
			),
		).toBe(false);
	});

	test("the idle Dictation menu needs Open YEN at Login", () => {
		expect(
			read(
				"yen-terminal/overlays/macos/Sources/Features/Dictation/DictationController.swift",
			),
		).toMatch(
			/func updateIdlePresence\(\)[\s\S]{0,200}if DictationController\.backgroundModeActive/,
		);
		expect(says(manual, "a template waveform when idle, or")).toBe(false);
		expect(
			says(manual, /With Open YEN at Login on, a waveform icon stays/),
		).toBe(true);
		expect(
			says(llms, /^- With Open YEN at Login on, an idle menu bar item/m),
		).toBe(true);
	});

	test("the theme dock and the palette rows are described as they are built", () => {
		expect(says(llms, "a dock with every bundled theme as a swatch")).toBe(
			false,
		);
		expect(says(llms, "a dock with the curated themes and your own")).toBe(
			true,
		);
		expect(says(llms, "Every action entry shows its keyboard shortcut")).toBe(
			false,
		);
	});

	test("the session icons belong to the tab sidebar", () => {
		// The horizontal tab shows only its title and pane count.
		expect(
			says(
				manual,
				"In the tab sidebar, a tab whose panes all run in sessions shows a stacked-rectangles icon",
			),
		).toBe(true);
		expect(
			says(
				manual,
				"reads Reconnecting to <Mac>. The icon is in the tab sidebar.",
			),
		).toBe(true);
	});

	test("the Settings preview shows a cursor change at once", () => {
		expect(
			read(
				"yen-terminal/overlays/macos/Sources/Features/Settings/SettingsStudioPreview.swift",
			),
		).toContain("controller.cursorStyle");
		expect(
			says(manual, "preview appears after you refocus a terminal window"),
		).toBe(false);
	});

	test("the README's structure table names the app and only paths that exist", () => {
		const table = readme.split("## Structure")[1]?.split("## License")[0] ?? "";
		const paths = [...table.matchAll(/`([^`]+\/)`/g)].map((m) => m[1] ?? "");
		expect(paths.length).toBeGreaterThan(8);
		expect(paths).toContain("yen-app/");
		expect(
			paths.filter(
				// The engine mirror is downloaded, so a fresh checkout lacks it.
				(path) =>
					path !== "yen-terminal/ghostty/" && !existsSync(join(root, path)),
			),
		).toEqual([]);
	});

	test("the privacy text names the translation languages macOS downloads", () => {
		const settings = read(
			"yen-terminal/overlays/macos/Sources/Features/Settings/SettingsController.swift",
		);
		expect(says(settings, "session.prepareTranslation()")).toBe(true);
		const privacy = read("components/docs/legal-privacy-content.tsx").replace(
			/\s+/g,
			" ",
		);
		for (const phrase of [
			"macOS downloads and manages the speech assets, and the translation languages if you turn on translation.",
			"on-device speech recognition and translation, and language-asset management by macOS.",
		]) {
			expect({ phrase, said: says(privacy, phrase) }).toEqual({
				phrase,
				said: true,
			});
		}
	});

	test("the manual names only commands that the terminal's right-click menu has", () => {
		const view = read(
			"yen-app/inherited/macos/Sources/YEN/Surface View/SurfaceView_AppKit.swift",
		);
		const menu = [...view.matchAll(/addItem\(withTitle: "([^"…]+)…?"/g)].map(
			(match) => match[1] ?? "",
		);
		expect(menu.length).toBeGreaterThan(5);
		const row =
			manual.match(/Right-click in a terminal .*?menu with ([^.]+)\./)?.[1] ??
			"";
		const named = row.split(/ \/ |, (?:and )?/).map((name) => name.trim());
		expect(named.length).toBeGreaterThan(1);
		expect(named.filter((name) => !menu.includes(name))).toEqual([]);
	});

	test("no page offers the new-window action, which the engine refuses on macOS", () => {
		for (const text of [llms, manual, readme]) {
			expect(says(text, "+new-window")).toBe(false);
		}
	});
});
