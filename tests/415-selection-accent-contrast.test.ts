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
    print("style outline-\\(contrast)-\\(differentiate) \\(style.showsOutline ? 1 : 0) 0 0 0")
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

type Reading = Record<string, Record<string, RGBA>>;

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
	const reading: Reading = {};
	for (const row of ran.stdout.trim().split("\n")) {
		const [group, key, ...values] = row.split(" ");
		reading[group] ??= {};
		reading[group][key] = values.map(Number) as RGBA;
	}
	return reading;
}

const linear = (v: number) =>
	v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
const luminance = ([r, g, b]: RGB) =>
	0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b);
const ratio = (a: RGB, b: RGB) => {
	const [high, low] = [luminance(a), luminance(b)].sort((x, y) => y - x);
	return (high + 0.05) / (low + 0.05);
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

let readings = new Map<string, Reading>();
beforeAll(() => {
	const binary = build();
	readings = new Map(
		accents.map(([name, value]) => [name, resolve(binary, value)]),
	);
}, 600_000);
const reading = (name: string) => {
	const found = readings.get(name);
	if (!found) throw new Error(`no reading for ${name}`);
	return found;
};

function expectReadable(
	accent: RGBA,
	text: RGBA,
	fill: RGBA,
	colors: Record<string, RGBA>,
	fillOpacity: number,
) {
	const background = rgb(colors.windowBackground);
	// Text and thin strokes in the accent keep 4.5:1 on the window background.
	expect(ratio(rgb(text), background)).toBeGreaterThanOrEqual(4.5);
	// White label text on a solid accent fill keeps 4.5:1.
	expect(ratio([1, 1, 1], rgb(fill))).toBeGreaterThanOrEqual(4.5);
	// The palette's selected row: label text on the accent tint.
	const row = over([accent[0], accent[1], accent[2], fillOpacity], background);
	expect(ratio(over(colors.label, row), row)).toBeGreaterThanOrEqual(4.5);
	// An accent that already reads stays the accent.
	if (ratio(rgb(accent), background) >= 4.5) {
		expect(text).toEqual(accent);
	}
}

describe("selection colors under every system accent", () => {
	test("the brand color is #ff5100 in both of its names", () => {
		const { brand } = reading("Blue");
		for (const key of ["yenBrand", "overlayAccent"]) {
			expect(brand[key][0], key).toBeCloseTo(1, 4);
			expect(brand[key][1], key).toBeCloseTo(81 / 255, 4);
			expect(brand[key][2], key).toBeCloseTo(0, 4);
			expect(brand[key][3], key).toBeCloseTo(1, 4);
		}
	});

	test("Increase Contrast and Differentiate Without Color add the outline", () => {
		const { style } = reading("Blue");
		expect(style["outline-false-false"][0]).toBe(0);
		expect(style["outline-true-false"][0]).toBe(1);
		expect(style["outline-false-true"][0]).toBe(1);
	});

	for (const scheme of ["light", "dark"]) {
		test(`Multicolor, ${scheme}`, () => {
			const blue = reading("Blue");
			const colors = blue[scheme];
			expectReadable(
				blue.brand.yenBrand,
				colors.brandText,
				colors.brandFill,
				colors,
				blue.style.fillOpacity[0],
			);
		});
	}

	for (const [name] of accents) {
		for (const scheme of ["light", "dark"]) {
			test(`${name}, ${scheme}`, () => {
				const colors = reading(name)[scheme];
				// The selection color is the system accent itself.
				expect(colors.selectionAccent).toEqual(colors.controlAccent);
				expectReadable(
					colors.controlAccent,
					colors.selectionAccentText,
					colors.selectionAccentFill,
					colors,
					reading(name).style.fillOpacity[0],
				);
			});
		}
	}
});
