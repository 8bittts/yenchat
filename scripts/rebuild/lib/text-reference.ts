import assert from "node:assert/strict";

export type TextGroup = {
	name: string;
	font: string;
	points: number;
	scale: number;
	config: string[];
	texts: string[];
};

const families: Record<string, { family: string; postscript: string }> = {
	"JetBrainsMono-Regular.ttf": {
		family: "JetBrains Mono",
		postscript: "JetBrainsMono",
	},
	"GeistMono-Regular.ttf": { family: "Geist Mono", postscript: "GeistMono" },
};

const utf16 = (text: string) => Buffer.from(text, "utf16le").swap16();

/** The Mac can have the real family, so discovery must find this copy under a name of its own. */
export function renamedFont(name: string, bytes: Buffer) {
	const names = families[name];
	assert(names, `Unknown reference font ${name}`);
	const family = "YenReferenceFace".slice(0, names.family.length);
	const copy = Buffer.from(bytes);
	let found = 0;
	for (const [from, to] of [
		[names.family, family],
		[names.postscript, family.slice(0, names.postscript.length)],
	] as const) {
		const pattern = utf16(from);
		for (
			let at = copy.indexOf(pattern);
			at >= 0;
			at = copy.indexOf(pattern, at)
		) {
			utf16(to).copy(copy, at);
			found += 1;
		}
	}
	assert(found > 1, `${name} does not hold its own names`);
	return { family, bytes: copy };
}

function checkGlyph(line: string, label: string) {
	const match = /^G \d+ [01] -?\d+ -?\d+ (\d+) (\d+) ([0-9a-f]+) \S.*$/.exec(
		line,
	);
	assert(match, `${label}: damaged glyph line`);
	const [, width, height, mask] = match;
	assert.equal(
		mask?.length,
		Number(width) * Number(height) * 2,
		`${label}: mask size`,
	);
}

function checkTexts(lines: string[], group: TextGroup) {
	const seen: string[] = [];
	for (const line of lines) {
		if (line.startsWith("CASE ")) seen.push(line.slice(5));
		else {
			assert(seen.length, `${group.name}: glyph before its text`);
			checkGlyph(line, group.name);
		}
	}
	assert.deepEqual(
		seen,
		group.texts.map((text) => Buffer.from(text).toString("hex")),
		`${group.name}: texts`,
	);
}

/** Takes the program's lines out of the build log and refuses a list with a missing part. */
export function referenceLines(log: string, groups: TextGroup[]) {
	const lines = log.split("\n");
	const start = lines.indexOf(`BEGIN ${groups.length}`);
	const end = lines.indexOf("END", start);
	assert(start >= 0 && end > start, "The engine did not finish the list");
	// The engine's log shares the stream.
	const body = lines
		.slice(start + 1, end)
		.filter((line) => !/^\[\w+\] \(\w+\): /.test(line));
	const heads = body.flatMap((line, at) =>
		line.startsWith("GROUP ") ? [at] : [],
	);
	assert.equal(heads[0], 0, "The list does not start with a group");
	assert.equal(heads.length, groups.length, "The list lacks a group");
	for (const [at, group] of groups.entries()) {
		const head = body[heads[at] ?? 0]?.split(" ") ?? [];
		assert.deepEqual(
			head.slice(1, 4),
			[group.name, `${group.points}`, `${group.scale}`],
			"Group order",
		);
		assert.equal(head.length, 21, `${group.name}: metrics`);
		checkTexts(body.slice((heads[at] ?? 0) + 1, heads[at + 1]), group);
	}
	return `${body.join("\n")}\n`;
}
