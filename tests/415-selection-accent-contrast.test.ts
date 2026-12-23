import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Builds `Helpers/YENBrandColor.swift` on its own and resolves its colors in a
// process whose argument domain picks each system accent, so the values are
// the ones AppKit gives the app, not a copy of them. The ratios are computed
// here from WCAG 2: 4.5:1 for text.

const helper = join(
	process.cwd(),
	"yen-terminal/overlays/macos/Sources/Helpers/YENBrandColor.swift",
);
const root = mkdtempSync(join(tmpdir(), "yen-selection-accent-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

type RGBA = [number, number, number, number];
type RGB = [number, number, number];

const driver = `
import AppKit
import SwiftUI

func line(_ name: String, _ color: NSColor) -> String {
    let c = color.usingColorSpace(.sRGB)!
    return "\\(name) \\(c.redComponent) \\(c.greenComponent) \\(c.blueComponent) \\(c.alphaComponent)"
}
for (scheme, name) in [("light", NSAppearance.Name.aqua), ("dark", .darkAqua)] {
    NSAppearance(named: name)!.performAsCurrentDrawingAppearance {
        for (key, color) in [
            ("selectionAccent", NSColor.selectionAccent),
            ("controlAccent", NSColor.controlAccentColor),
            ("selectionAccentText", NSColor.selectionAccentText),
            ("selectionAccentFill", NSColor.selectionAccentFill),
            ("windowBackground", NSColor.windowBackgroundColor),
            ("label", NSColor.labelColor),
            // The Multicolor choice: the app's AccentColor asset, the brand orange.
            ("brandText", YENAccentContrast.readable(NSColor(Color.yenBrand), on: .windowBackgroundColor)),
            ("brandFill", YENAccentContrast.readable(NSColor(Color.yenBrand), on: .white)),
        ] {
            print(scheme, line(key, color))
        }
    }
}
print("brand", line("yenBrand", NSColor(Color.yenBrand)))
print("brand", line("overlayAccent", NSColor(Color.overlayAccent)))
print("style fillOpacity \\(OverlayAccentSelection.fillOpacity) 0 0 0")
for (contrast, differentiate) in [(false, false), (true, false), (false, true)] {
    let style = OverlayAccentSelection.style(increasedContrast: contrast, differentiateWithoutColor: differentiate)
    print("style outline-\\(contrast)-\\(differentiate) \\(style.outline != nil ? 1 : 0) 0 0 0")
}
`;

function build(): string {
	const main = join(root, "main.swift");
	writeFileSync(main, driver);
	const binary = join(root, "accent");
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
			helper,
			main,
		],
		{ encoding: "utf8" },
	);
	expect(built.status, built.stderr).toBe(0);
	return binary;
}

type Reading = Map<string, RGBA>;

function resolve(binary: string, accent: number): Reading {
	const ran = spawnSync(
		binary,
		["-AppleAccentColor", `<integer>${accent}</integer>`],
		{
			encoding: "utf8",
			timeout: 60_000,
		},
	);
	expect(ran.status, `${ran.stdout}${ran.stderr}`).toBe(0);
	const reading: Reading = new Map();
	for (const row of ran.stdout.trim().split("\n")) {
		const [group, key, ...values] = row.split(" ");
		reading.set(`${group} ${key}`, values.map(Number) as RGBA);
	}
	return reading;
}

const linear = (v: number) =>
	v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
const luminance = ([r, g, b]: RGB) =>
	0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b);
const ratio = (a: RGB, b: RGB) => {
	const [first, second] = [luminance(a), luminance(b)];
	return (Math.max(first, second) + 0.05) / (Math.min(first, second) + 0.05);
};
const over = ([r, g, b, a]: RGBA, under: RGB): RGB => [
	r * a + under[0] * (1 - a),
	g * a + under[1] * (1 - a),
	b * a + under[2] * (1 - a),
];
const rgb = ([r, g, b]: RGBA): RGB => [r, g, b];

// System Settings > Appearance > Accent color, as AppKit stores it.
const accents: [string, number][] = [
	["Graphite", -1],
	["Red", 0],
	["Orange", 1],
	["Yellow", 2],
	["Green", 3],
	["Blue", 4],
	["Purple", 5],
	["Pink", 6],
];

const readings = new Map<string, Reading>();
beforeAll(() => {
	const binary = build();
	for (const [name, value] of accents)
		readings.set(name, resolve(binary, value));
}, 600_000);

/** One printed color: `pick("Blue", "light", "controlAccent")`. */
function pick(accent: string, group: string, key: string): RGBA {
	const found = readings.get(accent)?.get(`${group} ${key}`);
	if (!found) throw new Error(`no ${group} ${key} for ${accent}`);
	return found;
}

/** What is wrong with the colors drawn for one accent. */
function faults(
	accent: RGBA,
	text: RGBA,
	fill: RGBA,
	background: RGB,
	label: RGBA,
	fillOpacity: number,
): string[] {
	const row = over([accent[0], accent[1], accent[2], fillOpacity], background);
	const ratios: [string, number][] = [
		["text or a thin stroke on the window", ratio(rgb(text), background)],
		["white on the solid fill", ratio([1, 1, 1], rgb(fill))],
		["label text on the palette's selected row", ratio(over(label, row), row)],
	];
	const low = ratios
		.filter(([, value]) => !(value >= 4.5))
		.map(([what, value]) => `${what} has ${value.toFixed(2)}:1`);
	const changed =
		ratio(rgb(accent), background) >= 4.5 && String(text) !== String(accent);
	return changed ? [...low, "a readable accent was changed"] : low;
}

describe("selection colors under every system accent", () => {
	test("the brand color is #ff5100 in both of its names", () => {
		for (const key of ["yenBrand", "overlayAccent"]) {
			const [r, g, b, a] = pick("Blue", "brand", key);
			expect(r, key).toBeCloseTo(1, 4);
			expect(g, key).toBeCloseTo(81 / 255, 4);
			expect(b, key).toBeCloseTo(0, 4);
			expect(a, key).toBeCloseTo(1, 4);
		}
	});

	test("Increase Contrast and Differentiate Without Color add the outline", () => {
		expect(pick("Blue", "style", "outline-false-false")[0]).toBe(0);
		expect(pick("Blue", "style", "outline-true-false")[0]).toBe(1);
		expect(pick("Blue", "style", "outline-false-true")[0]).toBe(1);
	});

	test("the selection color is the system accent, and what it draws is readable in light and dark", () => {
		const found: string[] = [];
		for (const scheme of ["light", "dark"]) {
			const judge = (name: string, from: string, keys: string[]) => {
				const [accent = "", text = "", fill = ""] = keys;
				const at = (key: string) => pick(from, scheme, key);
				const wrong = faults(
					name === "Multicolor" ? pick(from, "brand", accent) : at(accent),
					at(text),
					at(fill),
					rgb(at("windowBackground")),
					at("label"),
					pick(from, "style", "fillOpacity")[0],
				);
				found.push(...wrong.map((w) => `${name}, ${scheme}: ${w}`));
			};
			judge("Multicolor", "Blue", ["yenBrand", "brandText", "brandFill"]);
			for (const [name] of accents) {
				expect([name, pick(name, scheme, "selectionAccent")]).toEqual([
					name,
					pick(name, scheme, "controlAccent"),
				]);
				judge(name, name, [
					"controlAccent",
					"selectionAccentText",
					"selectionAccentFill",
				]);
			}
		}
		expect(found).toEqual([]);
	});
});
