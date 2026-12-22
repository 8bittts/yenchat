import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { HomeClient } from "@/app/home-client";

// The homepage's split preview copies the Border rows of the app's Settings.
// It must name the version the page offers and claim only the rows it has.

const page = renderToStaticMarkup(<HomeClient version="9.876" />);
const start = page.indexOf('id="splits"');
const splits = page.slice(start, page.indexOf("<section", start));
const text = splits.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");

describe("the homepage split preview", () => {
	test("names the version the page offers", () => {
		expect(start).toBeGreaterThan(0);
		expect(text).toContain("Settings › Appearance › Border YEN 9.876");
		expect(text).not.toMatch(/YEN [12]\.\d{3}/);
	});

	test("claims only the rows it shows", () => {
		const settings = text.slice(text.indexOf("Settings › Appearance"));
		for (const row of ["Weight", "Spark", "Aura"])
			expect(settings).toContain(row);
		// The app's section also has the Border switch, Color and Outline.
		expect(settings).not.toMatch(/\bOutline (?:Window|Focused Pane)\b/);
		expect(text).not.toContain("the same Border rows");
		expect(text).toContain(
			"the Weight, Spark, and Aura rows of the app’s Settings",
		);
	});
});
