// What `129-render-compare.ts` draws and how it judges two captures of it: a
// fixed page of text, and the comparison of the page cell by cell. No window
// position or chrome counts, because a marker in the first and the last cells
// of the page gives the grid of each capture.

import { inflateSync } from "node:zlib";

export const COLUMNS = 96;
const MARKER = 4;
/** The largest difference of one color channel that rounding can cause. */
export const TOLERANCE = 1;

interface Line {
	section: string;
	text: string;
}

const ESC = "\x1b[";
const range = (first: number, count: number) =>
	Array.from({ length: count }, (_, i) => String.fromCodePoint(first + i)).join(
		"",
	);
const styled = (...parts: [sgr: string, text: string][]) =>
	parts.map(([sgr, text]) => `${ESC}${sgr}m${text}${ESC}0m`).join(" ");

/** A picture of 6 by 6 pixels, some of them translucent. */
const PNG =
	"iVBORw0KGgoAAAANSUhEUgAAAAYAAAAGCAYAAADgzO9IAAAAYElEQVR42hXMMRXAQAgE0ZVDfUq2RkRqREQEdZTgiszV/81Imgx9a71berLlHZ2VYjYCiDcrnu0A4qRkwF/aFAbsHN+iWBVFAcWqKOpCUzTQrJqigb6rAYbVUAwwrObsD+FlSdV0HQTNAAAAAElFTkSuQmCC";

/** The bytes of a picture without a file format: a gradient whose rows and columns all differ. */
const gradient = (width: number, height: number, alpha: number) =>
	Buffer.from(
		Array.from({ length: width * height }, (_, i) => {
			const [x, y] = [i % width, Math.floor(i / width)];
			return [x * 9, y * 13, 220 - x * 5, alpha];
		}).flat(),
	).toString("base64");

/** Shows a picture of the kitty graphics protocol at the cursor, which stays there. */
const image = (keys: string, data: string) =>
	`\x1b_Ga=T,q=2,C=1,${keys};${data}\x1b\\`;

const WORDS = "Sphinx of black quartz, judge my vow 0123456789";

/** SGR 5 needs a blinking cursor as a control in a separate sequence of captures. */
const LINES: Line[] = [
	{ section: "ascii", text: range(0x20, 95) },
	{ section: "ascii", text: `${range(0xa1, 95)}` },
	{
		section: "ligatures",
		text: "-> => == != === !== >= <= |> <| :: ... && || ++ -- // /* */ <!-- --> ~> <=> www 0xFF #{ }",
	},
	{ section: "bold", text: styled(["1", WORDS], ["1", "-> != ==="]) },
	{ section: "italic", text: styled(["3", WORDS], ["1;3", WORDS]) },
	{
		section: "faint, inverse and struck",
		text: styled(
			["2", "faint words"],
			["7", "inverse words"],
			["9", "struck words"],
			["53", "overlined words"],
			["8", "hidden"],
			["7;1;3", "inverse bold italic"],
		),
	},
	{
		section: "underlines",
		text: styled(
			["4", "single gjpqy"],
			["4:2", "double gjpqy"],
			["4:3", "curly gjpqy"],
			["4:4", "dotted gjpqy"],
			["4:5", "dashed gjpqy"],
			["4:3;58:2::255:80:0", "colored gjpqy"],
		),
	},
	{
		section: "wide",
		text: "漢字かなカナ한국어中文測試ＡＢＣ１２３、。「」｜混合mixed漢a字b",
	},
	{
		section: "combining",
		text: "e\u0301 n\u0303 a\u030a o\u0308\u0304 Z\u0351\u036b\u0343 क्षि நி ที่ ลำ עִבְרִית العربية ម្ដ g\u0332",
	},
	{
		section: "emoji",
		text: "😀 🎉 ❤ ❤\ufe0e ❤\ufe0f ☎\ufe0e ☎\ufe0f 👍🏽 👩\u200d💻 👨\u200d👩\u200d👧 🇯🇵 1\ufe0f\u20e3 🏳\ufe0f\u200d🌈 ✅ ⚠ ⚠\ufe0f",
	},
	{ section: "box drawing", text: range(0x2500, 64) },
	{ section: "box drawing", text: range(0x2540, 64) },
	{
		section: "box drawing",
		text: styled(["1", "┏━┳━┓ ╔═╦═╗ ╭─┬─╮"], ["31", "├─┼─┤ ╠═╬═╣ ╰─┴─╯"]),
	},
	{ section: "blocks", text: `${range(0x2580, 32)} ${range(0x25a0, 32)}` },
	{ section: "blocks", text: range(0x2801, 90) },
	{ section: "legacy computing", text: range(0x1fb00, 90) },
	{ section: "powerline", text: range(0xe0a0, 4) + range(0xe0b0, 37) },
	{
		section: "nerd font",
		text: [0xe5fa, 0xe700, 0xf000, 0xf0001, 0xf400, 0xe300]
			.map((first) => range(first, 8).split(/(?:)/u).join(" "))
			.join(" "),
	},
	{
		section: "images",
		text: [
			`${image("f=100,c=5,r=1", PNG)}      png scaled`,
			`${image("f=32,s=20,v=12", gradient(20, 12, 255))}    own size`,
			`${image("f=32,s=20,v=12,c=8,r=1,z=-1", gradient(20, 12, 255))}below it`,
			`${image("f=32,s=20,v=12,c=4,r=1", gradient(20, 12, 120))}seen through`,
			`${image("f=32,s=20,v=12,x=5,y=3,w=9,h=6,X=3,Y=2", gradient(20, 12, 255))}    cut and moved`,
		].join(" "),
	},
	{ section: "no glyph", text: `${range(0x10fff0, 8)} \u0378 \u{e0080}` },
	{
		section: "palette",
		text: Array.from({ length: 16 }, (_, i) =>
			styled([`38;5;${i}`, "Aa"], [`48;5;${i}`, "Aa"]),
		).join(""),
	},
	...[0, 1, 2].map((third) => ({
		section: "256 colors",
		text: Array.from(
			{ length: 80 },
			(_, i) => `${ESC}48;5;${16 + third * 80 + i}m `,
		).join(""),
	})),
	{
		section: "true color",
		text: Array.from(
			{ length: 90 },
			(_, i) =>
				`${ESC}48;2;0;${Math.round(i * 2.8)};${255 - Math.round(i * 2.8)};38;2;255;${Math.round(i * 2.8)};0mg`,
		).join(""),
	},
];

/** The page's lines, one empty row after each marker row. */
export const PAGE: readonly (Line & { row: number })[] = LINES.map(
	(line, i) => ({ ...line, row: i + 2 }),
);
export const ROWS = LINES.length + 4;

/** The bytes a pane prints: no cursor, no wrapping, and clear of the window's corners. */
export function pageBytes(): string {
	const at = (row: number, column: number) => `${ESC}${row + 2};${column + 3}H`;
	const marker = `${ESC}48;2;255;0;255m${" ".repeat(MARKER)}${ESC}0m`;
	return [
		`${ESC}?25l${ESC}?7l${ESC}2J`,
		at(0, 0) + marker,
		...PAGE.map((line) => `${at(line.row, 0)}${line.text}${ESC}0m`),
		at(ROWS - 1, COLUMNS - MARKER) + marker,
	].join("");
}

// ---------------------------------------------------------------- captures

export interface Picture {
	width: number;
	height: number;
	/** Red, green and blue of each pixel, one byte each. */
	rgb: Uint8Array;
}

function unfilter(
	raw: Uint8Array,
	height: number,
	stride: number,
	step: number,
): Uint8Array {
	const out = new Uint8Array(height * stride);
	const paeth = (a: number, b: number, c: number) => {
		const p = a + b - c;
		const pa = Math.abs(p - a);
		const pb = Math.abs(p - b);
		const pc = Math.abs(p - c);
		if (pa <= pb && pa <= pc) return a;
		return pb <= pc ? b : c;
	};
	const guess = [
		() => 0,
		(a: number) => a,
		(_a: number, b: number) => b,
		(a: number, b: number) => (a + b) >> 1,
		paeth,
	];
	for (let y = 0; y < height; y++) {
		const from = y * (stride + 1);
		const predict = guess[raw[from] as number];
		if (!predict) throw new Error(`the capture has PNG filter ${raw[from]}`);
		for (let x = 0; x < stride; x++) {
			const at = y * stride + x;
			const left = x >= step ? (out[at - step] as number) : 0;
			const up = y > 0 ? (out[at - stride] as number) : 0;
			const corner =
				x >= step && y > 0 ? (out[at - stride - step] as number) : 0;
			out[at] = (raw[from + 1 + x] as number) + predict(left, up, corner);
		}
	}
	return out;
}

/** Read what `screencapture` writes: RGB or RGBA, 8 or 16 bits, not interlaced. */
export function readPng(file: Uint8Array): Picture {
	const bytes = Buffer.from(file);
	if (bytes.subarray(1, 4).toString("latin1") !== "PNG")
		throw new Error("the capture is not a PNG");
	const width = bytes.readUInt32BE(16);
	const height = bytes.readUInt32BE(20);
	const [bits, color, , , interlace] = bytes.subarray(24, 29);
	if ((bits !== 8 && bits !== 16) || (color !== 2 && color !== 6) || interlace)
		throw new Error(
			`the capture has bits=${bits} color=${color} interlace=${interlace}`,
		);
	const data: Buffer[] = [];
	for (let at = 8; at < bytes.length; at += bytes.readUInt32BE(at) + 12)
		if (bytes.subarray(at + 4, at + 8).toString("latin1") === "IDAT")
			data.push(bytes.subarray(at + 8, at + 8 + bytes.readUInt32BE(at)));
	const channels = color === 6 ? 4 : 3;
	const size = bits / 8;
	const step = channels * size;
	const raw = inflateSync(Buffer.concat(data));
	if (raw.length !== height * (width * step + 1))
		throw new Error("the capture is cut short");
	const pixels = unfilter(raw, height, width * step, step);
	const rgb = new Uint8Array(width * height * 3);
	for (let i = 0; i < width * height; i++)
		for (let c = 0; c < 3; c++)
			rgb[i * 3 + c] = pixels[i * step + c * size] as number;
	return { width, height, rgb };
}

export interface Grid {
	left: number;
	top: number;
	cellWidth: number;
	cellHeight: number;
}

const isMarker = (p: Picture, i: number) =>
	(p.rgb[i * 3] as number) > 200 &&
	(p.rgb[i * 3 + 1] as number) < 110 &&
	(p.rgb[i * 3 + 2] as number) > 200;

/** Where the page lies, from its first and its last marker. */
export function findGrid(picture: Picture): Grid {
	const total = picture.width * picture.height;
	let first = 0;
	while (first < total && !isMarker(picture, first)) first++;
	let last = total - 1;
	while (last > first && !isMarker(picture, last)) last--;
	if (last <= first) throw new Error("the capture shows no marker");
	const left = first % picture.width;
	const top = Math.floor(first / picture.width);
	const cellWidth = ((last % picture.width) - left + 1) / COLUMNS;
	const cellHeight = (Math.floor(last / picture.width) - top + 1) / ROWS;
	let run = 0;
	while (isMarker(picture, first + run)) run++;
	if (
		!Number.isInteger(cellWidth) ||
		!Number.isInteger(cellHeight) ||
		cellWidth < 4 ||
		run !== cellWidth * MARKER
	)
		throw new Error(
			`the markers give no grid: cell ${cellWidth}x${cellHeight}, marker ${run} pixels wide`,
		);
	return { left, top, cellWidth, cellHeight };
}

export interface SectionResult {
	section: string;
	/** Cells that show more than one color, so text and not an empty page. */
	inked: number;
	different: number;
	/** The first different cells as `row:column`, counted from 1. */
	where: string[];
	largest: number;
}

export interface Comparison {
	cell: string;
	sections: SectionResult[];
	problems: string[];
}

interface Side {
	picture: Picture;
	grid: Grid;
}

function pixel({ picture, grid }: Side, row: number, column: number) {
	const start =
		((grid.top + row * grid.cellHeight) * picture.width +
			grid.left +
			column * grid.cellWidth) *
		3;
	return (x: number, y: number, channel: number) =>
		picture.rgb[start + (y * picture.width + x) * 3 + channel] as number;
}

/** The largest channel difference in one cell, and whether the first side shows ink there. */
function compareCell(a: Side, b: Side, row: number, column: number) {
	const one = pixel(a, row, column);
	const two = pixel(b, row, column);
	let largest = 0;
	let inked = false;
	for (let y = 0; y < a.grid.cellHeight; y++)
		for (let x = 0; x < a.grid.cellWidth; x++)
			for (let c = 0; c < 3; c++) {
				const value = one(x, y, c);
				largest = Math.max(largest, Math.abs(value - two(x, y, c)));
				if (value !== one(0, 0, c)) inked = true;
			}
	return { largest, inked };
}

/** Compare the pages of two captures. An empty `problems` means that every cell is equal. */
export function comparePages(
	reference: Picture,
	candidate: Picture,
): Comparison {
	const a = { picture: reference, grid: findGrid(reference) };
	const b = { picture: candidate, grid: findGrid(candidate) };
	const cell = `${a.grid.cellWidth}x${a.grid.cellHeight}`;
	const other = `${b.grid.cellWidth}x${b.grid.cellHeight}`;
	if (cell !== other)
		return {
			cell,
			sections: [],
			problems: [`the cell is ${cell} in the reference and ${other} here`],
		};
	const sections = new Map<string, SectionResult>();
	for (const { section, row } of PAGE) {
		const seen = sections.get(section) ?? {
			section,
			inked: 0,
			different: 0,
			where: [],
			largest: 0,
		};
		sections.set(section, seen);
		for (let column = 0; column < COLUMNS; column++) {
			const { largest, inked } = compareCell(a, b, row, column);
			if (inked) seen.inked++;
			seen.largest = Math.max(seen.largest, largest);
			if (largest <= TOLERANCE) continue;
			seen.different++;
			if (seen.where.length < 8) seen.where.push(`${row + 1}:${column + 1}`);
		}
	}
	const problems = [...sections.values()].flatMap((s) => [
		// A block of color has no ink of its own; every other section is text.
		...(s.inked === 0 && s.section !== "256 colors"
			? [`${s.section}: the reference shows no text`]
			: []),
		...(s.different > 0
			? [
					`${s.section}: ${s.different} cells differ by up to ${s.largest}, first ${s.where.join(" ")}`,
				]
			: []),
	]);
	return { cell, sections: [...sections.values()], problems };
}
