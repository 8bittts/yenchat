import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

// Version 2.000 removes the two links to btc.email (the 2.000 trim list): the
// Help menu item and the About window button. Help keeps YEN Help, and About
// keeps its Docs button.

const repoRoot = process.cwd();
const macos = join(repoRoot, "yen-terminal/overlays/macos");

function overlaySources(dir: string): Record<string, string> {
	const out: Record<string, string> = {};
	for (const entry of readdirSync(dir, { withFileTypes: true })) {
		const full = join(dir, entry.name);
		if (entry.isDirectory()) Object.assign(out, overlaySources(full));
		else if (/\.(?:swift|xib)$/.test(entry.name))
			out[full.slice(macos.length + 1)] = readFileSync(full, "utf8");
	}
	return out;
}

describe("btc.email links removal", () => {
	const sources = overlaySources(macos);
	const xib = sources["Sources/App/MainMenu.xib"] ?? "";
	const about = sources["Sources/Features/About/AboutView.swift"] ?? "";

	test("the scan has a file set, the main menu and the About view", () => {
		expect(Object.keys(sources).length).toBeGreaterThan(300);
		expect(xib).toContain('systemMenu="help"');
		expect(about).toContain("struct AboutView: View");
	});

	test("no overlay source or menu links to btc.email or names its action, outlet or icon", () => {
		const hits: string[] = [];
		for (const [path, text] of Object.entries(sources)) {
			text.split("\n").forEach((line, index) => {
				if (/btc\.email|BitcoinEmail|BtcEmail|bitcoinsign|"Bitcoin/i.test(line))
					hits.push(`${path}:${index + 1}`);
			});
		}
		expect(hits).toEqual([]);
	});

	test("Help holds YEN Help only", () => {
		const helpMenu = xib.match(
			/<menu key="submenu" title="Help" systemMenu="help"[\s\S]*?<\/menu>/,
		)?.[0];
		expect(helpMenu).toBeDefined();
		const titles = Array.from(
			helpMenu?.matchAll(/<menuItem title="([^"]+)"/g) ?? [],
			(match) => match[1],
		);
		expect(titles).toEqual(["YEN Help"]);
	});

	test("About keeps its Docs button and no other", () => {
		const buttons = Array.from(
			about.matchAll(/Button\("([^"]+)"\)/g),
			(match) => match[1],
		);
		expect(buttons).toEqual(["Docs"]);
	});
});
