import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

// Ghostty's custom app icon is a feature YEN 2.000 drops, so the baseline table
// records the opt-out, and the backlog names it beside the adopted features.

const read = (path: string) => readFileSync(join(process.cwd(), path), "utf8");

/** The text of one heading's section, up to the next heading of any level. */
function section(doc: string, heading: string): string {
	const start = doc.indexOf(`${heading}\n`);
	expect(start, heading).toBeGreaterThanOrEqual(0);
	const body = doc.slice(start + heading.length);
	return body.slice(0, body.search(/\n#{1,6} /));
}

describe("the custom app icon opt-out", () => {
	test("is a row of the Ghostty feature baseline", () => {
		const table = section(
			read("_docs/04-security.md"),
			"### Ghostty Feature Baseline",
		);
		expect(table).toMatch(
			/^\| [^|]*`macos-icon`[^|]* \| Opted out \| [^|]+ \|$/m,
		);
	});

	test("is in the backlog's baseline decisions", () => {
		const decisions = section(
			read("_docs/todos.md"),
			"### Ghostty feature baseline decisions",
		);
		expect(decisions).toMatch(/`macos-icon`.*Decision: opt out\./);
	});
});
