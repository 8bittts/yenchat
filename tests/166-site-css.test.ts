import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";

// Mobile browsers paint the root background in the safe areas, behind a
// collapsed toolbar, and in overscroll past the footer. The site header and
// footer are always dark, so a light root shows as a pale band below the
// footer and above the header on phones.

const css = readFileSync("app/globals.css", "utf8");
const layout = readFileSync("app/layout.tsx", "utf8");
/** The app's border weights, in points: the split demo draws the same ones. */
const weights =
	readFileSync(
		"yen-terminal/overlays/macos/Sources/Features/Settings/SettingsStudioPanes.swift",
		"utf8",
	).match(/enum SettingsBorderWeight\b[^}]*/)?.[0] ?? "";

function ruleBody(selector: string): string {
	const start = css.indexOf(`${selector} {`);
	expect(start, `rule ${selector}`).toBeGreaterThanOrEqual(0);
	const open = css.indexOf("{", start);
	return css.slice(open + 1, css.indexOf("}", open));
}

function declaration(body: string, property: string): string | undefined {
	const match = body.match(new RegExp(`(?:^|[;\\s])${property}:\\s*([^;]+);`));
	return match?.[1]?.trim();
}

function resolveColor(value: string): string {
	const variable = value.match(/^var\((--[\w-]+)\)$/)?.[1];
	if (!variable) {
		return value.toLowerCase();
	}
	const defined = css.match(new RegExp(`${variable}:\\s*([^;]+);`))?.[1];
	expect(defined, `definition of ${variable}`).toBeDefined();
	return resolveColor((defined ?? "").trim());
}

const footerColor = resolveColor(
	declaration(
		ruleBody(".ph-site :is(header.bg-background, footer, #mobile-site-nav)"),
		"--color-background",
	) ?? "",
);

describe("mobile root backdrop", () => {
	test("html and body paint the footer color in every theme", () => {
		expect(footerColor).toMatch(/^#[0-9a-f]{6}$/);
		for (const selector of ["\thtml", "\tbody"]) {
			const background = declaration(ruleBody(selector), "background-color");
			expect(background, `${selector.trim()} background-color`).toBeDefined();
			expect(resolveColor(background ?? "")).toBe(footerColor);
		}
		expect(css).not.toMatch(/\.dark\s+(?:html|body)\s*\{[^}]*background/);
	});

	test("browser chrome theme-color matches the dark header", () => {
		const constants = readFileSync("app/constants.ts", "utf8");
		const chrome = constants.match(/chrome:\s*"(#[0-9a-fA-F]{6})"/)?.[1];
		expect(chrome?.toLowerCase()).toBe(footerColor);
		expect(layout).toContain(
			'<meta name="theme-color" content={COLORS.chrome} />',
		);
		expect(readFileSync("app/manifest.ts", "utf8")).toContain(
			"theme_color: COLORS.chrome,",
		);
	});
});

// The homepage chapter nav has five two-word labels. On a phone a single
// squeezed row split "Split panes", "Field guide" and "Release log" across two
// lines. Labels must stay whole, and phones get aligned columns instead.
function mediaBlock(query: string): string {
	const start = css.indexOf(`@media ${query} {`);
	expect(start, `@media ${query}`).toBeGreaterThanOrEqual(0);
	let depth = 0;
	for (let index = css.indexOf("{", start); index < css.length; index++) {
		if (css[index] === "{") depth++;
		if (css[index] === "}" && --depth === 0) {
			return css.slice(start, index + 1);
		}
	}
	return "";
}

describe("homepage chapter nav on phones", () => {
	test("chapter labels stay whole, in aligned columns", () => {
		expect(mediaBlock("(max-width: 700px)")).toMatch(
			/\.ph-chapters a \{[^}]*white-space: nowrap;/,
		);
		const phone = mediaBlock("(max-width: 639px)");
		expect(phone).toMatch(/\.ph-chapters \.ph-wrap \{[^}]*display: grid;/);
		expect(phone).toMatch(/grid-template-columns: repeat\(3, max-content\);/);
	});
});

// Switching the homepage split preview between Comfortable and Compact must
// not change the preview's size, or every section below it jumps. Compact
// may only restyle the panes inside the grid, never the grid box itself.
const boxProperties =
	/(?:^|[;{\s])(padding|gap|row-gap|column-gap|margin|width|height|min-height|max-height|grid-template-columns|grid-template-rows|border-width|border)\s*:/;

/** Every rule body whose selector list makes `.ph-splits-compact` the styled element. */
function compactContainerRules(): string[] {
	const bodies: string[] = [];
	for (const match of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
		const selectors = (match[1] ?? "").split(",").map((s) => s.trim());
		if (selectors.some((s) => /\.ph-splits-compact$/.test(s))) {
			bodies.push(match[2] ?? "");
		}
	}
	return bodies;
}

describe("split preview size", () => {
	test("Compact never changes the preview grid's own box", () => {
		const rules = compactContainerRules();
		expect(rules.length).toBeGreaterThan(0);
		for (const body of rules) {
			expect(body).not.toMatch(boxProperties);
		}
	});
});

// The app draws the aura behind the focused outline, so the outline keeps its
// own color. The slot's glow lies over the pane: an inset shadow there would
// tint the outline, and an orange aura turned it from green to yellow.
describe("split preview outline", () => {
	test("the glow over the pane falls outside it, and the inner glow lies under the outline", () => {
		expect(ruleBody(".ph-pane-slot.ph-aura::after")).toMatch(/box-shadow:/);
		expect(ruleBody(".ph-pane-slot.ph-aura::after")).not.toMatch(
			/\binset\s+0 0/,
		);
		const inner = ruleBody(".ph-aura .ph-pane::before");
		expect(inner).toMatch(/box-shadow:\s*inset 0 0/);
		expect(declaration(inner, "z-index")).toBe("-1");
		expect(declaration(ruleBody(".ph-pane"), "isolation")).toBe("isolate");
	});
});

// `overflow-x: hidden` on body, beside the same rule on html, makes body a
// scroll container that never scrolls, and a sticky child then never sticks.
describe("sticky guide heading", () => {
	test("body clips sideways overflow without becoming a scroll container", () => {
		expect(mediaBlock("(min-width: 900px)")).toMatch(
			/\.ph-guide-intro \{[^}]*position: sticky;/,
		);
		expect(declaration(ruleBody("\tbody"), "overflow-x")).toBe("clip");
	});
});

// Tailwind puts utilities above the base layer, so a scroll-smooth class on
// the root wins over the base rule that turns smooth scrolling off for
// visitors who ask for reduced motion.
describe("reduced motion", () => {
	test("the root sets smooth scrolling in the base layer only", () => {
		expect(mediaBlock("(prefers-reduced-motion: reduce)")).toMatch(
			/html \{[^}]*scroll-behavior: auto;/,
		);
		expect(layout).toMatch(/<html\b/);
		expect(layout).not.toMatch(/<html\b[^>]*scroll-smooth/);
	});
});

function luminance(hex: string): number {
	const [r = 0, g = 0, b = 0] = [1, 3, 5]
		.map((at) => Number.parseInt(hex.slice(at, at + 2), 16) / 255)
		.map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
	return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(a: string, b: string): number {
	const [light = 0, dark = 0] = [luminance(a), luminance(b)].sort(
		(x, y) => y - x,
	);
	return (light + 0.05) / (dark + 0.05);
}

/** The outline color that the last rule naming `selector` and `:focus-visible` sets. */
function focusOutline(selector: string): string {
	let color = "";
	for (const match of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
		if (!match[1]?.includes(selector) || !match[1].includes(":focus-visible")) {
			continue;
		}
		color = declaration(match[2] ?? "", "outline-color") ?? color;
	}
	return color;
}

// The app draws the spark on the outline at the outline's own width, with a
// round glow 5 times as wide and never under 8 points.
describe("split preview spark", () => {
	const width = "var(--ph-outline-width)";

	test("the spark and the outline share one width at every weight", () => {
		const outline = ruleBody('.ph-pane[aria-pressed="true"]');
		expect(declaration(outline, "outline")).toStartWith(width);
		expect(declaration(outline, "outline-offset")).toBe(`calc(-1 * ${width})`);
		expect(declaration(ruleBody(".ph-spark"), "stroke-width")).toBe(width);
		const rect = ruleBody(".ph-spark rect");
		expect(declaration(rect, "x")).toBe(`calc(${width} / 2)`);
		expect(declaration(rect, "y")).toBe(`calc(${width} / 2)`);
		const points = (weight: string) =>
			weights.match(new RegExp(`case ${weight} = (\\d+)`))?.[1];
		for (const weight of ["thin", "thick"]) {
			const rule = ruleBody(`.ph-splits[data-weight="${weight}"]`);
			expect(declaration(rule, "--ph-outline-width")).toBe(
				`${points(weight)}px`,
			);
		}
		expect(css).toContain(`--ph-outline-width: ${points("regular")}px;`);
	});

	test("the glow is wider than the spark, and no other rule narrows it", () => {
		expect(declaration(ruleBody(".ph-spark"), "--ph-spark-glow")).toBe(
			`max(5 * ${width}, 8px)`,
		);
		expect(css).toMatch(
			/\.ph-spark-glow-1 \{\s*stroke-width: var\(--ph-spark-glow\)/,
		);
		expect(css).not.toMatch(/\.ph-spark rect \{[^}]*stroke-width/);
	});
});

// The focus ring takes the text color of the control. A filled button has dark
// text on a green fill, and its ring sits outside the fill, on a dark ground.
describe("keyboard focus on filled buttons", () => {
	const night = resolveColor("var(--ph-night)");
	for (const selector of [
		".ph-download",
		".ph-primary",
		'.ph-segment button[aria-pressed="true"]',
	]) {
		test(`${selector} has a ring that shows on the dark ground`, () => {
			const ring = focusOutline(selector);
			expect(ring, `outline-color for ${selector}`).not.toBe("");
			expect(contrast(resolveColor(ring), night)).toBeGreaterThanOrEqual(3);
		});
	}
});

// An open chapter holds closed disclosures, so the sign follows its own
// disclosure and not any open ancestor.
describe("disclosure sign", () => {
	test("only the open disclosure's own summary shows the minus sign", () => {
		expect(css).toMatch(
			/details\[open\] > summary \.ph-disclosure:after \{[^}]*transform: none;/,
		);
		expect(css).not.toMatch(/details\[open\] \.ph-disclosure/);
	});
});

// An SVG drawn as a CSS background is its own document: currentColor there is
// black, whatever the link's color is, and black does not show on dark ground.
describe("hover squiggle under links", () => {
	function squiggle(selector: string): string {
		const file = ruleBody(selector).match(
			/--squiggle: url\("(\/[\w-]+\.svg)"\);/,
		)?.[1];
		expect(file, `--squiggle in ${selector}`).toBeDefined();
		return readFileSync(`public${file}`, "utf8");
	}
	const stroke = (svg: string) =>
		svg.match(/stroke='(#[0-9a-f]{6})'/)?.[1] ?? "";

	test("its stroke shows on the ground of each theme and of the header", () => {
		const paper = resolveColor("var(--ph-paper)");
		expect(contrast(stroke(squiggle("\t:root")), paper)).toBeGreaterThan(3);
		for (const dark of [
			"\t.dark",
			".ph-site :is(header.bg-background, footer, #mobile-site-nav)",
		]) {
			expect(contrast(stroke(squiggle(dark)), footerColor)).toBeGreaterThan(3);
		}
	});

	test("it holds still for reduced motion", () => {
		for (const selector of ["\t:root", "\t.dark"]) {
			expect(squiggle(selector)).toMatch(
				/prefers-reduced-motion: reduce\)[^}]*animation: none;/,
			);
		}
	});
});
