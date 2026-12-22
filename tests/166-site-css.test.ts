import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";

// Mobile browsers paint the root background in the safe areas, behind a
// collapsed toolbar, and in overscroll past the footer. The site header and
// footer are always dark, so a light root shows as a pale band below the
// footer and above the header on phones.

const css = readFileSync("app/globals.css", "utf8");
const layout = readFileSync("app/layout.tsx", "utf8");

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
