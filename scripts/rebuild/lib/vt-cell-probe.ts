import assert from "node:assert/strict";

const glyph = `a${"\u{E0100}".repeat(64)}`;
export const probeInput =
	"5ba2a560cd076b272d0eb553cd1cad1d802fd959cdb66bae51be195b8ce0e69c";
export const cellProbe = new TextEncoder().encode(`\x1b[?2027h${glyph}!`);

export function checkCellProbe(screen: {
	size: number[];
	rows: { c: unknown[][] }[];
}) {
	assert.deepEqual(screen.size, [20, 4]);
	assert.deepEqual(
		screen.rows.map((row) => row.c.map((cell) => cell.slice(0, 2))),
		[
			[
				[0, glyph],
				[1, "!"],
			],
			[],
			[],
			[],
		],
		"Replay must retain all 65 code points and the adjacent marker",
	);
}
