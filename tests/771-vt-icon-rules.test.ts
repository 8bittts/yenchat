import { describe, expect, test } from "bun:test";
import { nerdFontTable } from "../scripts/rebuild/lib/nerd-font-table";

const zeros = Array(256).fill(0);
const block = zeros.with(0x31, 1).with(0x32, 1).with(0x40, 2);
const list = (values: number[]) =>
	`[${values.length}]u16 = .{ ${values.join(", ")} };`;
// Character page 0x26 uses the second block. Every other page has no rule.
const pages = Array(0x1100).fill(0).with(0x26, 256);
const rules = `[3]Elem = .{
	null,
	.{
		.size = .fit_cover1,
		.height = .icon,
	},
	.{
		.size = .stretch,
		.align_horizontal = .end,
		.align_vertical = .center1,
		.max_constraint_width = 1,
		.max_xy_ratio = 0.7,
		.pad_left = -0.03,
		.relative_width = 0.5,
		.relative_y = 0.25,
	},
};`;
const source = (stage3 = rules) =>
	[
		`pub const stage1: ${list(pages)}`,
		`pub const stage2: ${list([...zeros, ...block])}`,
		`pub const stage3: ${stage3}`,
	].join("\n");

describe("icon rules of the engine", () => {
	test("become ranges with one rule each", () => {
		expect(nerdFontTable(source())).toEqual({
			ranges: [
				[0x2631, 0x2632, 0],
				[0x2640, 0x2640, 1],
			],
			rules: [
				[3, 0, 0, 1, 2, 0, 0, 0, 0, 0, 1, 1, 0, 0],
				[4, 2, 4, 0, 1, 0.7, -0.03, 0, 0, 0, 0.5, 1, 0, 0.25],
			],
		});
	});

	test.each([
		["a new field", rules.replace(".height", ".tilt"), "Unknown rule fields"],
		["a new size", rules.replace(".stretch", ".squash"), "Unknown size"],
		["a value that is no number", rules.replace("0.7", "x"), "Unknown max_xy"],
		["a missing rule", rules.replace("[3]", "[4]"), "stage3 is incomplete"],
		["a rule out of range", rules.replace("[3]", "[2]"), "stage3"],
	])("%s stops the script", (_, stage3, message) => {
		expect(() => nerdFontTable(source(stage3))).toThrow(message);
	});

	test("a short page list stops the script", () => {
		const short = source().replace("[512]u16", "[513]u16");
		expect(() => nerdFontTable(short)).toThrow("stage2 is incomplete");
	});
});
