import assert from "node:assert/strict";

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
