import { expect, test } from "bun:test";
import {
	compareCases,
	expectedReplies,
	type ReplayCase,
} from "../scripts/rebuild/lib/vt-comparison";

const input = {
	name: "printer/byte",
	input: "fixture",
	state: "reference",
	candidate: "reviewed",
};
const actual: ReplayCase = {
	name: input.name,
	input: input.input,
	reference: { exit: 0, state: "reference" },
	candidate: { exit: 0, state: "reviewed" },
};
const second = { ...input, name: "printer/whole" };
const other = { ...actual, name: second.name };

test("requires each reviewed input and both independently produced state digests", () => {
	expect(compareCases([input, second], [other, actual])).toBe(2);
	expect(() => compareCases([], [])).toThrow();
	for (const rows of [
		[actual],
		[actual, actual],
		[actual, { ...other, input: "substitution" }],
		[other, { ...actual, reference: { exit: 1, state: "reference" } }],
		[other, { ...actual, candidate: { exit: 133, state: "reviewed" } }],
		[other, { ...actual, candidate: { exit: 0, state: "another cell" } }],
		[other, { ...actual, reference: { exit: 0, state: "old" } }],
	]) {
		expect(() => compareCases([input, second], rows)).toThrow();
	}
});
test("only device-queries inserts the no-printer response before the color response", () => {
	const start = "1b5b306e";
	const color = "1b5b3f3939373b316e";
	const end = "ff";
	const previous = start + color + end;
	expect(expectedReplies("device-queries", previous)).toBe(
		`${start}1b5b3f31336e${color}${end}`,
	);
	expect(expectedReplies("other", previous)).toBe(previous);
	expect(() => expectedReplies("device-queries", start)).toThrow();
	expect(() =>
		expectedReplies("device-queries", previous + previous),
	).toThrow();
});
