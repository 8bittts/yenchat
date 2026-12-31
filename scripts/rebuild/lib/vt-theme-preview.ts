import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { CliAnswer } from "./cli-home";
import { GUIDE_LINK } from "./vt-cli-help";
import { type CliOracle, SILENT, STEP } from "./vt-cli-oracle";

const hex = (...parts: number[]) =>
	`#${parts.map((part) => (part % 256).toString(16).padStart(2, "0")).join("")}`;

/** A theme with colors that differ from those of each other seed. */
const theme = (seed: number, more = "") => {
	const [low, high] = seed % 3 ? [seed * 2, 255 - seed] : [255 - seed, seed];
	const palette = Array.from(
		{ length: 16 },
		(_, i) => `palette = ${i}=${hex(i * 16 + seed, seed * 5 + i, 255 - i)}`,
	);
	return `${palette.join("\n")}
background = ${hex(low, low, low + 3)}
foreground = ${hex(high, high, high - 1)}
${more}`;
};

const pointers = `cursor-color = #ff8800
cursor-text = #001122
selection-background = #335577
selection-foreground = #eeddcc
`;

const LONG = "A theme with a name that is much wider than the list";

const BROKEN = "Broken Theme";
/** The address that the engine draws in place of the manual. */
const REFERENCE = "https://yen.chat/docs/config/reference";

const themes: Record<string, string> = {
	...Object.fromEntries(
		Array.from({ length: 45 }, (_, i) => [
			`Night ${String(i + 1).padStart(2, "0")}`,
			theme(i + 1, i % 2 ? pointers : ""),
		]),
	),
	"3024 Day": theme(60, pointers),
	[BROKEN]: theme(7, "nonsense = 1\nbackground = nope\n"),
	"Only a background": "background = #203040\n",
	"Zenith of 28 characters here": theme(10),
	"Zenith of 29 characters there": theme(11),
	"azure sky": theme(12),
	// Never selected here: the engine counts the bytes of a name to fill its row.
	"N夜 Night": theme(14),
	"Café crème": theme(8),
	[LONG]: theme(13),
};

const ESC = "\x1b";
/** The least that a terminal answers: its device attributes. */
const START = `${ESC}[?62c`;
/** A terminal that reports its light or dark appearance. */
const DARK = [`${ESC}[?2031;2$y${START}`, `${ESC}[?997;1n`];
const mouse = (button: number, column: number, row: number, end = "M") =>
	`${ESC}[<${button};${column};${row}${end}`;
const [UP, DOWN] = [`${ESC}[A`, `${ESC}[B`];
const [HOME, END] = [`${ESC}[H`, `${ESC}[F`];
const [PAGE_UP, PAGE_DOWN] = [`${ESC}[5~`, `${ESC}[6~`];

const shown = (
	name: string,
	[columns, rows]: [number, number],
	steps: string[],
	more: { args?: string[]; read?: string[] } = {},
) => ({ name, args: ["+list-themes"], columns, rows, steps, ...more });

const WIDE: [number, number] = [100, 48];
const USUAL: [number, number] = [80, 24];
const SMALL: [number, number] = [50, 12];

const CASES = [
	shown("moves", WIDE, [START, "j", DOWN, "k", "+", UP, "-", "q"]),
	shown("jumps", USUAL, [
		...[START, "G", "g", END, HOME, PAGE_DOWN, PAGE_DOWN, PAGE_DOWN],
		...[PAGE_UP, "\x04", "\x15", "q"],
	]),
	shown("a theme with errors", WIDE, [START, "j", "j", "j", "q"]),
	shown("names of other widths", USUAL, [START, "G", "k", "k", "q"]),
	shown("numbers", WIDE, [START, "h", "d", "x", "q"]),
	shown("dark", WIDE, [...DARK, "j", "?", "q"]),
	shown("help", WIDE, [START, "?", ESC, `${ESC}OP`, "?", "?", "q"]),
	shown("help in a usual window", USUAL, [START, "?", "q"]),
	shown("help in a small window", SMALL, [START, "?", "q"]),
	shown("filters", USUAL, [START, "G", "f", "f", "f", "q"]),
	shown("filter with the first theme", WIDE, [START, "f", "f", "f", "q"], {
		args: ["+list-themes", "--color=light"],
	}),
	shown("search", USUAL, [
		...[START, "/", "n", "i", "4", "\r", "j", "j", "/", "\x7f", "\x7f"],
		...["\x7f", "0", " ", "7", "\x15", "Z", "e", "2", "9", ESC, "\x18", "q"],
	]),
	shown("search with no match", USUAL, [
		...[START, "/", "q", "\r", `${SILENT}j`, `${SILENT}\r`, "\x18", "q"],
	]),
	shown("search in a list that scrolled", USUAL, [
		...[START, "G", PAGE_UP, PAGE_UP, ..."kkkkk", "/", "0", "4", ESC, "q"],
	]),
	shown("text of the search", USUAL, [
		...[START, "/", ..."night azure", `${ESC}[D`, `${ESC}[D`, "x", "\x01"],
		...["y", `${ESC}[C`, "\x05", "\x17", "\x01", "\x0b", ESC, "q"],
	]),
	shown("long search", USUAL, [
		...[START, "/", ..."a long text that is wider than its box"],
		...["\x01", "\x05", ESC, "q"],
	]),
	shown("save", WIDE, [START, "j", "\r", ESC, "\r", `${SILENT}w`, "\r", "q"], {
		read: ["Library/Application Support/com.yenchat.yen/auto/theme.yen"],
	}),
	shown("save in a usual window", USUAL, [START, "\r", "q"]),
	shown("copies", USUAL, [START, `${SILENT}c`, `${SILENT}C`, "q"]),
	shown("mouse", USUAL, [
		...[START, mouse(65, 60, 5), mouse(65, 5, 5), mouse(64, 60, 5)],
		...[mouse(35, 5, 9), mouse(35, 60, 9), mouse(0, 5, 7)],
		...[
			mouse(0, 5, 7, "m"),
			`${SILENT}${mouse(0, 40, 9, "m")}`,
			mouse(2, 5, 9, "m"),
			"q",
		],
	]),
	shown("mouse in a list that scrolled", USUAL, [
		...[START, "G", mouse(0, 5, 3, "m"), mouse(65, 50, 20), "q"],
	]),
	shown("control and c", SMALL, [START, "j", "\x03"]),
];

/** The themes, and each case with the bytes that every step sends to the terminal. */
export async function themePreview(oracle: CliOracle) {
	// A previous Swift run may have created the same name with different UTF-8 bytes.
	const digest = createHash("sha256").update(JSON.stringify(themes));
	const folder = `/private/tmp/yen-themes-${digest.digest("hex").slice(0, 8)}`;
	const root = mkdtempSync(folder.slice(0, -6));
	try {
		return await recordPreview(oracle, folder, root);
	} finally {
		rmSync(root, { recursive: true });
	}
}

async function recordPreview(oracle: CliOracle, folder: string, root: string) {
	mkdirSync(join(root, "themes"));
	for (const [name, text] of Object.entries(themes)) {
		writeFileSync(join(root, "themes", name), text, { flag: "wx" });
	}
	// Preserve the width of the rendered path and replace only full base64 groups in the clipboard.
	assert(root.length === folder.length && (root.length + 1) % 3 === 0);
	const stable = (text: string) =>
		text
			.replaceAll(root, folder)
			.replaceAll(btoa(`${root}/`), btoa(`${folder}/`));
	const inputs = CASES.map(({ name: _, ...input }) => ({
		...input,
		env: { YEN_RESOURCES_DIR: root },
	}));
	const answers = await oracle.each(inputs);
	const cases = CASES.map(({ name, args, columns, rows, steps }, i) => {
		const { out, status, err, after } = answers[i] as CliAnswer;
		assert.deepEqual({ name, status, err }, { name, status: 0, err: "" });
		// The escape character needs 6 bytes in JSON, and its symbol 3. The cells after the address keep their place.
		const [, ...frames] = stable(out)
			.replaceAll(ESC, "␛")
			.replaceAll(GUIDE_LINK.yen, GUIDE_LINK.yen.padEnd(REFERENCE.length))
			.split(STEP);
		assert.equal(frames.length, steps.length, name);
		const keys = steps.map((step) => step.replace(SILENT, ""));
		return { name, args, columns, rows, steps: keys, frames, after };
	});
	// The preview draws the errors from memory that it used again, so another action must name them.
	const { out } = await oracle.run({
		args: ["+validate-config", `--config-file=${root}/themes/${BROKEN}`],
	});
	const errors = stable(out).trimEnd().split("\n");
	assert.equal(errors.length, 2, out);
	return { folder, themes, broken: { name: BROKEN, errors }, cases };
}
