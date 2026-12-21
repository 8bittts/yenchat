import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { JSDOM } from "jsdom";

// The application menu items YEN adopts from Ghostty, read from the menu file
// the app loads.
const repoRoot = process.cwd();
const app = "yen-terminal/overlays/macos/Sources/App";
const xib = new JSDOM(
	readFileSync(join(repoRoot, app, "MainMenu.xib"), "utf8"),
	{ contentType: "text/xml" },
).window.document;

const APP_DELEGATE = xib
	.querySelector('customObject[customClass="AppDelegate"]')
	?.getAttribute("id");

function appMenuItems(): Element[] {
	const menu = xib.querySelector('menu[systemMenu="apple"] > items');
	return [...(menu?.children ?? [])];
}

function appMenuItem(title: string): Element {
	const found = appMenuItems().filter(
		(item) => item.getAttribute("title") === title,
	);
	expect(found, title).toHaveLength(1);
	return found[0] as Element;
}

/** The selector an item sends and the object it goes to. */
function action(item: Element) {
	const node = item.querySelector(":scope > connections > action");
	return {
		selector: node?.getAttribute("selector"),
		target: node?.getAttribute("target"),
	};
}

describe("Secure Keyboard Entry", () => {
	test("has the name macOS and Ghostty use", () => {
		expect(action(appMenuItem("Secure Keyboard Entry"))).toEqual({
			selector: "toggleSecureInput:",
			target: APP_DELEGATE,
		});
	});

	test("has no second name in the app, the manual or the docs", () => {
		const surfaces = [
			`${app}/MainMenu.xib`,
			`${app}/AppDelegate.swift`,
			"yen-app/inherited/macos/Sources/Features/Secure Input/SecureInputOverlay.swift",
			"app/docs/docs-client.tsx",
			"public/llms.txt",
			"_docs/12-commands.md",
			"_docs/13-desktop-features.md",
		];
		for (const path of surfaces) {
			const text = readFileSync(join(repoRoot, path), "utf8");
			expect(text.length, path).toBeGreaterThan(0);
			expect(text, path).not.toMatch(/encrypted keyboard/i);
		}
		for (const path of [
			"app/docs/docs-client.tsx",
			"public/llms.txt",
			"_docs/13-desktop-features.md",
		]) {
			expect(readFileSync(join(repoRoot, path), "utf8"), path).toContain(
				"Secure Keyboard Entry",
			);
		}
	});
});

describe("Make YEN the Default Terminal", () => {
	const source = readFileSync(join(repoRoot, app, "AppDelegate.swift"), "utf8");

	/** The text of one Swift declaration, from its first line to its closing brace. */
	function declaration(opening: string): string {
		const lines = source.split("\n");
		const start = lines.findIndex((line) => line.trim().startsWith(opening));
		expect(start, opening).toBeGreaterThanOrEqual(0);
		const indent = /^\s*/.exec(lines[start] ?? "")?.[0] ?? "";
		const end = lines.findIndex(
			(line, i) => i > start && line === `${indent}}`,
		);
		return lines.slice(start, end + 1).join("\n");
	}

	test("follows Secure Keyboard Entry, as in Ghostty, and reaches the app delegate", () => {
		const item = appMenuItem("Make YEN the Default Terminal");

		expect(action(item)).toEqual({
			selector: "setAsDefaultTerminal:",
			target: APP_DELEGATE,
		});
		expect(item.previousElementSibling).toBe(
			appMenuItem("Secure Keyboard Entry"),
		);
		expect(item.hasAttribute("keyEquivalent")).toBe(false);
	});

	test("asks macOS to open Unix executables with this app and reports a failure", () => {
		const body = declaration("@IBAction func setAsDefaultTerminal(");

		expect(body).toMatch(
			/NSWorkspace\.shared\.setDefaultApplication\(\s*at: Bundle\.main\.bundleURL,\s*toOpen: \.unixExecutable\s*\)/,
		);
		expect(body).toContain("YEN could not become the default terminal: ");
		expect(body).toContain("error.localizedDescription");
	});

	test("is dimmed while this app is the default terminal", () => {
		expect(declaration("func validateMenuItem(")).toMatch(
			/case #selector\(setAsDefaultTerminal\(_:\)\):\s*return NSWorkspace\.shared\.defaultTerminal != Bundle\.main\.bundleURL/,
		);
	});

	test("claims a type the app declares it can open as a shell", () => {
		const plist = new JSDOM(
			readFileSync(
				join(repoRoot, "yen-app/inherited/macos/YEN-Info.plist"),
				"utf8",
			),
			{ contentType: "text/xml" },
		).window.document;
		const types = [...plist.querySelectorAll("dict")].filter((dict) =>
			[...dict.children].some(
				(node) =>
					node.tagName === "key" &&
					node.textContent === "CFBundleTypeRole" &&
					node.nextElementSibling?.textContent === "Shell",
			),
		);

		expect(types).toHaveLength(1);
		expect(types[0]?.textContent).toContain("public.unix-executable");
	});

	test("is in the manual, llms.txt and the owner doc", () => {
		for (const path of [
			"app/docs/docs-client.tsx",
			"public/llms.txt",
			"_docs/13-desktop-features.md",
		]) {
			const text = readFileSync(join(repoRoot, path), "utf8");
			expect(text.replace(/\s+/g, " "), path).toContain(
				"Make YEN the Default Terminal",
			);
		}
	});
});

describe("the Window menu", () => {
	test("keeps Return To Default Size in the group of the pane size items", () => {
		const items = [
			...(xib.querySelector('menu[systemMenu="window"] > items')?.children ??
				[]),
		];
		const groups: string[][] = [[]];
		for (const item of items) {
			if (item.getAttribute("isSeparatorItem") === "YES") groups.push([]);
			else groups.at(-1)?.push(item.getAttribute("title") ?? "");
		}
		const group = groups.find((g) => g.includes("Return To Default Size"));
		expect(group?.slice(-2)).toEqual(["Resize Pane", "Return To Default Size"]);
	});
});
