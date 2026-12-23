import { expect, test } from "bun:test";
import {
	checkReflowScreen,
	compareCases,
	compareReflow,
	expectedReplies,
	type ReplayCase,
} from "../scripts/rebuild/lib/vt-comparison";

import { fixtureDigest } from "../scripts/rebuild/lib/vt-inputs";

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

test("the two resize streams have separate, complete receipts", () => {
	const chunks = Array.from({ length: 10 }, (_, i) => String(i));
	const rows = ["reflow-combining", "reflow-links"].flatMap((name, index) => {
		const state =
			index === 0
				? "f7c8a778da9cad4f32ae79595d26f7b9b4248f2174f6d50adc61b2e1d22da77b"
				: "fc1d1237d0f18040244b9e73ef0cd9f0ef6d64ea90f051ec96863f55d06b3394";
		return chunks.map((chunk) => ({
			name: `${name}/${chunk}`,
			input: "sample",
			reference: { exit: 0, state },
			candidate: { exit: 0, state },
		}));
	});
	const digest = fixtureDigest(rows);
	expect(compareReflow(chunks, rows, digest)).toBe(20);
	expect(() =>
		compareReflow(
			chunks,
			rows.map((row) => ({ ...row, input: "substitute" })),
			digest,
		),
	).toThrow();
	const missing = rows.slice(1);
	const repeated = rows.slice(10).concat(rows.slice(10));
	for (const incomplete of [missing, repeated]) {
		expect(() =>
			compareReflow(chunks, incomplete, fixtureDigest(incomplete)),
		).toThrow();
	}
	expect(() =>
		compareReflow(
			chunks,
			rows.map((row) => ({
				...row,
				candidate: { exit: 0, state: "wrong cell" },
			})),
			digest,
		),
	).toThrow();
});

function reflowScreen(links: boolean) {
	const cols = links ? 16 : 48;
	const name = links ? "reflow-links" : "reflow-combining";
	const rows = Array.from({ length: 16 }, () => ({ c: [] as unknown[][] }));
	const text = links
		? Array.from({ length: 96 }, (_, i) => String(i).padStart(2, "0")).join("")
		: "e\u0301n\u0303a\u0323\u0301".repeat(48);
	const segments = new Intl.Segmenter("en", {
		granularity: "grapheme",
	}).segment(`${text}!`);
	let i = 0;
	for (const { segment } of segments) {
		const url =
			links && segment !== "!"
				? `https://example.org/${Math.floor(i / 2) % 48}`
				: null;
		rows[Math.floor(i / cols)]?.c.push([i % cols, segment, 0, null, url]);
		i++;
	}
	const screen = { rows, size: [cols, 16] };
	return { cols, name, rows, screen };
}
test("reflow preserves combining marks, link boundaries and the final marker", () => {
	for (const links of [true, false]) {
		const { cols, name, rows, screen } = reflowScreen(links);
		checkReflowScreen(name, screen);
		expect(() =>
			checkReflowScreen(name, { ...screen, size: [cols + 1, 16] }),
		).toThrow();
		const first = rows[0]?.c[0];
		if (!first) throw new Error("missing first cell");
		first[links ? 4 : 1] = links ? "https://example.org/1" : "e";
		expect(() => checkReflowScreen(name, screen)).toThrow();
		first[links ? 4 : 1] = links ? "https://example.org/0" : "e\u0301";
		const end = rows[links ? 12 : 3]?.c[0];
		if (!end) throw new Error("missing final marker");
		end[4] = "https://example.org/0";
		expect(() => checkReflowScreen(name, screen)).toThrow();
	}
});
