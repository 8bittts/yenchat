import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { inflateRawSync } from "node:zlib";
import {
	referenceLines,
	renamedFont,
	type TextGroup,
} from "../scripts/rebuild/lib/text-reference";

const fixtures = join(import.meta.dir, "../yen-vt/Tests/Reference");
const group: TextGroup = {
	name: "one",
	font: "GeistMono-Regular.ttf",
	points: 13,
	scale: 2,
	config: [],
	texts: ["a", ""],
};
const head = `GROUP one 13 2 ${Array(17).fill("1").join(" ")}`;
const glyph = "G 0 0 1 -2 2 2 00ff10aa Some Face";
const log = ["noise", "BEGIN 1", head, "CASE 61", glyph, "CASE ", "END", ""];
const without = (line: string) => log.filter((item) => item !== line);

describe("text reference list", () => {
	test("keeps the drawn lines and drops the engine's log", () => {
		const mixed = log.toSpliced(3, 0, "[font_grid] (warn): not found: X");
		expect(referenceLines(mixed.join("\n"), [group])).toBe(
			`${head}\nCASE 61\n${glyph}\nCASE \n`,
		);
	});

	test.each([
		["no end", without("END")],
		["no start", without("BEGIN 1")],
		["no group", without(head)],
		["a missing text", without("CASE ")],
		["a glyph without a text", without("CASE 61")],
		["a foreign line", log.toSpliced(4, 0, "panic")],
		["a short mask", log.with(4, glyph.replace("aa", ""))],
		["another size", log.with(2, head.replace("13", "14"))],
	])("refuses %s", (_, lines) => {
		expect(() => referenceLines(lines.join("\n"), [group])).toThrow();
	});

	test.each(["text-reference.deflate", "text-reference-arial.deflate"])(
		"%s holds every text of the case list",
		(name) => {
			const groups: TextGroup[] = JSON.parse(
				readFileSync(join(fixtures, "text-cases.json"), "utf8"),
			);
			const saved = inflateRawSync(
				readFileSync(join(fixtures, name)),
			).toString();
			const [system, ...lines] = saved.split("\n");
			expect(system).toMatch(/^SYSTEM \w+$/);
			const body = lines.join("\n");
			const again = referenceLines(
				`BEGIN ${groups.length}\n${body}END`,
				groups,
			);
			expect(again).toBe(body);
		},
	);
	test("the two engine references differ only in the Arial Unicode MS fallback", () => {
		const cases = (name: string) =>
			inflateRawSync(readFileSync(join(fixtures, name)))
				.toString()
				.split(/(?=^CASE |^GROUP )/m);
		const original = cases("text-reference.deflate");
		const alternate = cases("text-reference-arial.deflate");
		expect(alternate).toHaveLength(original.length);
		let changed = 0;
		for (const [i, before] of original.entries()) {
			const after = alternate[i] ?? "";
			if (before === after) continue;
			const heart = before.startsWith(
				`CASE ${Buffer.from("❤︎X").toString("hex")}\n`,
			);
			const face = heart ? /^G .* Menlo\n/gm : /^G .* Osaka\n/gm;
			expect(before).toMatch(face);
			changed++;
			expect(after).toContain(" Arial Unicode MS\n");
			expect(after.replace(/^G .* Arial Unicode MS\n/gm, "")).toBe(
				before.replace(face, ""),
			);
		}
		expect(changed).toBe(15);
	});
});

describe("reference font copy", () => {
	test("changes the names and nothing else", () => {
		const bytes = readFileSync(join(fixtures, "GeistMono-Regular.ttf"));
		const copy = renamedFont("GeistMono-Regular.ttf", bytes);
		expect(copy.bytes.length).toBe(bytes.length);
		const utf16 = (text: string) => Buffer.from(text, "utf16le").swap16();
		expect(copy.bytes.includes(utf16("Geist Mono"))).toBe(false);
		expect(copy.bytes.includes(utf16(copy.family))).toBe(true);
		const changed = copy.bytes.filter((byte, at) => byte !== bytes[at]);
		expect(changed.length).toBeLessThan(100);
	});

	test("refuses a font without those names", () => {
		expect(() =>
			renamedFont("GeistMono-Regular.ttf", Buffer.alloc(9)),
		).toThrow();
		expect(() => renamedFont("Other.ttf", Buffer.alloc(9))).toThrow();
	});
});
