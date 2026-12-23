import assert from "node:assert/strict";
import { fixtureDigest } from "./vt-inputs";

interface Input {
	name: string;
	input: string;
}
export interface ExpectedCase extends Input {
	state: string;
	candidate: string;
}
interface Outcome {
	exit: number;
	state: string;
}
export interface ReplayCase extends Input {
	reference: Outcome;
	candidate: Outcome;
}

export function compareCases(expected: ExpectedCase[], actual: ReplayCase[]) {
	const pending = new Map(expected.map((row) => [row.name, row]));
	assert(pending.size > 0, "Empty VT matrix");
	assert.equal(pending.size, expected.length, "Duplicate expected VT case");
	for (const row of actual) {
		const want = pending.get(row.name);
		assert(want, `Unknown or repeated case ${row.name}`);
		assert.equal(row.input, want.input, `${row.name} input`);
		assert.deepEqual(
			row.reference,
			{ exit: 0, state: want.state },
			`${row.name} reference`,
		);
		assert.deepEqual(
			row.candidate,
			{ exit: 0, state: want.candidate },
			`${row.name} candidate`,
		);
		pending.delete(row.name);
	}
	assert.equal(pending.size, 0, "Missing VT cases");
	return actual.length;
}

export function expectedReplies(stream: string, replies: string) {
	if (stream !== "device-queries") return replies;
	const color = Buffer.from("\x1b[?997;1n").toString("hex");
	assert.equal(
		replies.split(color).length,
		2,
		"Expected one color response after the printer query",
	);
	return replies.replace(
		color,
		Buffer.from("\x1b[?13n").toString("hex") + color,
	);
}

// The historical driver's URI table holds 64 distinct destinations.
const links = Array.from(
	{ length: 96 },
	(_, i) =>
		`\x1b]8;;https://example.org/${i % 48}\x1b\\${String(i).padStart(2, "0")}\x1b]8;;\x1b\\`,
).join("");
const combining = "e\u0301n\u0303a\u0323\u0301".repeat(48);

function reflow(
	name: string,
	cols: number,
	width: number,
	text: string,
	state: string,
) {
	return {
		name,
		cols,
		rows: 16,
		state,
		ops: [
			{ write: new TextEncoder().encode(`${text}!`) },
			{ resize: [width, 16] },
		],
	};
}

export const reflowStreams = [
	reflow(
		"reflow-combining",
		12,
		48,
		`\x1b[?2027h${combining}`,
		"f7c8a778da9cad4f32ae79595d26f7b9b4248f2174f6d50adc61b2e1d22da77b",
	),
	reflow(
		"reflow-links",
		48,
		16,
		links,
		"fc1d1237d0f18040244b9e73ef0cd9f0ef6d64ea90f051ec96863f55d06b3394",
	),
];

interface ReflowScreen {
	size: number[];
	rows: { c: unknown[][] }[];
}

export function checkReflowScreen(name: string, screen: ReflowScreen) {
	const linked = name === "reflow-links";
	assert(linked || name === "reflow-combining");
	const cols = linked ? 16 : 48;
	assert.deepEqual(screen.size, [cols, 16], name);
	assert.equal(screen.rows.length, 16, name);
	const expected: unknown[][] = [];
	const count = linked ? 192 : 144;
	for (let i = 0; i < count; i++) {
		const number = Math.floor(i / 2);
		const glyph = linked
			? String(number).padStart(2, "0")[i % 2]
			: ["e\u0301", "n\u0303", "a\u0323\u0301"][i % 3];
		expected.push([
			Math.floor(i / cols),
			i % cols,
			glyph,
			linked ? `https://example.org/${number % 48}` : null,
		]);
	}
	expected.push([count / cols, 0, "!", null]);
	const actual = screen.rows.flatMap((row, y) =>
		row.c.map((cell) => [y, cell[0], cell[1], cell[4]]),
	);
	assert.deepEqual(actual, expected, name);
}

export function compareReflow(
	chunks: string[],
	rows: ReplayCase[],
	digest: string,
) {
	assert.equal(fixtureDigest(rows), digest, "Unreviewed reflow inputs");
	assert.equal(chunks.length, 10);
	const inputs = new Map(rows.map(({ name, input }) => [name, input]));
	const expected = reflowStreams.flatMap((stream) =>
		chunks.map((chunk) => {
			const name = `${stream.name}/${chunk}`;
			const input = inputs.get(name);
			assert(input, name);
			return { name, input, state: stream.state, candidate: stream.state };
		}),
	);
	return compareCases(expected, rows);
}
