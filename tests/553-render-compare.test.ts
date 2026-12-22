import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { deflateSync } from "node:zlib";
import {
	CONTROLS,
	launchConfig,
	putBack,
	refusedApp,
	settled,
	stopApp,
	verdict,
} from "../scripts/rebuild/129-render-compare";
import {
	COLUMNS,
	comparePages,
	findGrid,
	PAGE,
	type Picture,
	pageBytes,
	ROWS,
	readPng,
} from "../scripts/rebuild/lib/render-compare";
import { procInfo } from "../scripts/rebuild/lib/run-guard-proc";
import { compileStub, stubApp } from "../scripts/rebuild/lib/run-guard-stub";

type Color = [number, number, number];

interface Shape {
	left: number;
	top: number;
	cell: [number, number];
	chrome: Color;
	blankRow: number;
}

/** The color of one pixel of the page: the markers, or a dot pattern as the text. */
function pageColor(x: number, y: number, shape: Shape): Color {
	const [cw, ch] = shape.cell;
	const row = Math.floor(y / ch);
	const column = Math.floor(x / cw);
	const first = row === 0 && column < 4;
	const last = row === ROWS - 1 && column >= COLUMNS - 4;
	if (first || last) return [234, 51, 247];
	const dot = ((x % cw) * 3 + (y % ch) + column + row) % 5 === 0;
	return dot && row !== shape.blankRow ? [220, 220, 220] : [38, 43, 54];
}

/** A window with the page in it and chrome around the grid. */
function capture(options: Partial<Shape> = {}): Picture {
	const shape: Shape = {
		left: 7,
		top: 11,
		cell: [6, 10],
		chrome: [40, 44, 52],
		blankRow: -1,
		...options,
	};
	const [cw, ch] = shape.cell;
	const width = shape.left + COLUMNS * cw + 9;
	const height = shape.top + ROWS * ch + 5;
	const rgb = new Uint8Array(width * height * 3);
	for (let i = 0; i < width * height; i++) {
		const x = (i % width) - shape.left;
		const y = Math.floor(i / width) - shape.top;
		const inside = x >= 0 && y >= 0 && x < COLUMNS * cw && y < ROWS * ch;
		rgb.set(inside ? pageColor(x, y, shape) : shape.chrome, i * 3);
	}
	return { width, height, rgb };
}

/** Change one pixel of the cell at a page row and column, counted from 0. */
function damage(p: Picture, row: number, column: number, by: number): Picture {
	const grid = findGrid(p);
	const at =
		((grid.top + row * grid.cellHeight + 1) * p.width +
			grid.left +
			column * grid.cellWidth +
			1) *
		3;
	const rgb = p.rgb.slice();
	const old = rgb[at] as number;
	rgb[at] = old > 128 ? old - by : old + by;
	return { ...p, rgb };
}

function png(p: Picture, filter: number, bits: 8 | 16 = 8): Uint8Array {
	const size = bits / 8;
	const stride = p.width * 4 * size;
	const plain = new Uint8Array(p.height * stride).fill(255);
	for (let i = 0; i < p.width * p.height; i++)
		for (let c = 0; c < 3; c++)
			plain[(i * 4 + c) * size] = p.rgb[i * 3 + c] as number;
	const raw = new Uint8Array(p.height * (stride + 1));
	const step = 4 * size;
	for (let y = 0; y < p.height; y++) {
		raw[y * (stride + 1)] = filter;
		for (let x = 0; x < stride; x++) {
			const get = (dx: number, dy: number) =>
				x < dx || y < dy ? 0 : (plain[(y - dy) * stride + x - dx] as number);
			const a = get(step, 0);
			const b = get(0, 1);
			const c = x >= step ? get(step, 1) : 0;
			const near = [a, b, c].reduce((best, v) =>
				Math.abs(a + b - c - v) < Math.abs(a + b - c - best) ? v : best,
			);
			const guess = [0, a, b, (a + b) >> 1, near][filter] as number;
			raw[y * (stride + 1) + 1 + x] = (plain[y * stride + x] as number) - guess;
		}
	}
	const chunk = (name: string, data: Uint8Array) => {
		const length = Buffer.alloc(4);
		length.writeUInt32BE(data.length);
		return Buffer.concat([length, Buffer.from(name), data, Buffer.alloc(4)]);
	};
	const head = Buffer.alloc(13);
	head.writeUInt32BE(p.width, 0);
	head.writeUInt32BE(p.height, 4);
	head.set([bits, 6, 0, 0, 0], 8);
	return Buffer.concat([
		Buffer.from([0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10]),
		chunk("IHDR", head),
		chunk("IDAT", deflateSync(raw)),
		chunk("IEND", new Uint8Array()),
	]);
}

const rowOf = (section: string) =>
	PAGE.find((line) => line.section === section)?.row as number;

describe("the page", () => {
	test("has every kind of text that the row names", () => {
		const sections = new Set(PAGE.map((line) => line.section));
		for (const section of [
			"ascii",
			"ligatures",
			"bold",
			"italic",
			"underlines",
			"wide",
			"combining",
			"emoji",
			"box drawing",
			"powerline",
			"nerd font",
			"palette",
			"true color",
		])
			expect(sections).toContain(section);
		const bytes = pageBytes();
		for (const style of ["1", "3", "4", "4:2", "4:3", "4:4", "4:5", "7", "9"])
			expect(bytes).toContain(`\x1b[${style}m`);
	});

	test("keeps each line inside the columns, and shows no cursor", () => {
		for (const line of PAGE) {
			expect(Bun.stringWidth(line.text)).toBeGreaterThan(0);
			expect(Bun.stringWidth(line.text)).toBeLessThanOrEqual(COLUMNS);
		}
		expect(pageBytes()).toContain("\x1b[?25l");
	});
});

describe("two captures", () => {
	const reference = capture();

	test("are equal when only the chrome and the position differ", () => {
		const moved = capture({ left: 31, top: 60, chrome: [255, 81, 0] });
		const result = comparePages(reference, moved);
		expect(result.problems).toEqual([]);
		expect(result.cell).toBe("6x10");
		for (const section of result.sections)
			expect(section.inked).toBeGreaterThan(0);
	});

	test("differ when one pixel of one cell differs, and the cell is named", () => {
		const row = rowOf("emoji");
		const result = comparePages(reference, damage(reference, row, 12, 30));
		expect(result.problems).toEqual([
			`emoji: 1 cells differ by up to 30, first ${row + 1}:13`,
		]);
		// A rounding step of the color conversion is not a difference.
		expect(
			comparePages(reference, damage(reference, row, 12, 1)).problems,
		).toEqual([]);
	});

	test("differ when the font size gives another cell", () => {
		expect(
			comparePages(reference, capture({ cell: [7, 12] })).problems,
		).toEqual(["the cell is 6x10 in the reference and 7x12 here"]);
	});

	test("prove nothing when a line of the page is empty in both", () => {
		const row = rowOf("ligatures");
		const empty = capture({ blankRow: row });
		expect(comparePages(empty, empty).problems).toEqual([
			"ligatures: the reference shows no text",
		]);
	});

	test("are refused without both markers", () => {
		const blank = { ...reference, rgb: new Uint8Array(reference.rgb.length) };
		expect(() => findGrid(blank)).toThrow("shows no marker");
		const cut = {
			...reference,
			height: reference.height - 30,
			rgb: reference.rgb.slice(
				0,
				(reference.height - 30) * reference.width * 3,
			),
		};
		expect(() => findGrid(cut)).toThrow("the markers give no grid");
	});

	test("are read from PNG files with every filter and both depths", () => {
		const small = capture({ cell: [4, 5] });
		for (const filter of [0, 1, 2, 3, 4])
			expect(readPng(png(small, filter))).toEqual(small);
		expect(readPng(png(small, 1, 16))).toEqual(small);
		expect(() => readPng(new Uint8Array(40))).toThrow("not a PNG");
	});
});

describe("a run", () => {
	const equal = { cell: "6x10", sections: [], problems: [] };
	const wrong = { ...equal, problems: ["ligatures: 9 cells differ"] };

	test("gives both apps the colors and the font of the theme file", () => {
		const theme = "# YEN\nbackground = #262b36\npalette = 1=#e06c75\n";
		const config = launchConfig(theme, "/tmp/x/show.sh", []);
		expect(config).toContain("background = #262b36\npalette = 1=#e06c75");
		expect(config).toContain("command = direct:/tmp/x/show.sh");
		expect(config).toContain("font-size = 13");
		expect(config).not.toContain("theme =");
		expect(config).toContain("auto-update = off");
	});

	test("changes the font size in one control and the ligatures in the other", () => {
		expect(CONTROLS.map((control) => control.lines)).toEqual([
			["font-size = 16"],
			["font-feature = -calt"],
		]);
	});

	test("passes only when the pages are equal and each control differs", () => {
		const pages = { repeat: equal, candidate: equal };
		const controls = { "font size": wrong, "ligatures off": wrong };
		expect(verdict({ ...pages, ...controls })).toEqual([]);
		expect(verdict({ ...pages, ...controls, candidate: wrong })).toEqual([
			"candidate: ligatures: 9 cells differ",
		]);
		expect(verdict({ ...pages, ...controls, repeat: wrong })).toEqual([
			"repeat: ligatures: 9 cells differ",
		]);
		expect(verdict({ ...pages, ...controls, "ligatures off": equal })).toEqual([
			"ligatures off: the control shows no difference",
		]);
		expect(verdict({ ...pages, "font size": wrong })).toEqual([
			"ligatures off: not captured",
		]);
	});

	test("waits until the page is drawn and stands still", () => {
		const page = capture();
		const empty = { ...page, rgb: new Uint8Array(page.rgb.length) };
		const half = capture({ blankRow: rowOf("ligatures") });
		// Two equal pictures of an undrawn window are no page yet.
		expect(settled(empty, empty)).toContain("no marker");
		expect(settled(half, half)).toContain("ligatures");
		expect(settled(half, page)).toContain("ligatures");
		// What moves around the page does not count.
		expect(settled(page, capture({ chrome: [255, 81, 0] }))).toBe("");
	});

	test("starts only the verify copy and the private reference", () => {
		expect(refusedApp("candidate", "com.yenchat.yenverify")).toBe("");
		expect(refusedApp("reference", "com.yenchat.renderref")).toBe("");
		expect(refusedApp("candidate", "com.yenchat.yen")).toContain(
			"com.yenchat.yen",
		);
		expect(refusedApp("reference", "com.mitchellh.ghostty")).toContain(
			"com.mitchellh.ghostty",
		);
	});
});

describe("the end of a run", () => {
	test("stops the process that it started, and no other one of the same app", async () => {
		const dir = realpathSync(mkdtempSync(join(tmpdir(), "yen-553-")));
		const { bundle, executable } = stubApp(
			compileStub(dir),
			dir,
			"Reference",
			"com.yenchat.renderref",
		);
		const both = [0, 1].map(() =>
			Bun.spawn([executable], { stdout: "ignore" }),
		);
		const [ours, other] = both.map((p) => p.pid) as [number, number];
		try {
			const own = procInfo(ours);
			if (!own) throw new Error("the stand-in does not run");
			await stopApp(bundle, own);
			expect(procInfo(ours)).toBeNull();
			expect(procInfo(other)?.executable).toBe(executable);
		} finally {
			for (const p of both) p.kill();
			await Promise.all(both.map((p) => p.exited));
			rmSync(dir, { recursive: true, force: true });
		}
	}, 30_000);

	test("puts every preference domain back, also when one of them breaks", () => {
		const saved = ["one", "two", "three"].map((domain) => ({
			domain,
			backup: `/nowhere/${domain}.plist`,
			state: "present" as const,
		}));
		const seen: string[] = [];
		const lost = putBack(saved, (_backup, _state, domain = "") => {
			seen.push(domain);
			if (domain === "one") throw new Error("defaults import exited 1");
			return domain !== "two";
		});
		expect(seen).toEqual(["one", "two", "three"]);
		expect(lost).toEqual(["one", "two"]);
	});
});

test("the App Intents check runs each action that YEN offers", () => {
	const root = join(import.meta.dir, "..");
	const offered = readFileSync(
		join(root, "rebuild/rows/baseline-yen.jsonl"),
		"utf8",
	)
		.trim()
		.split("\n")
		.map((line) => JSON.parse(line) as { name: string; surface: string })
		.filter((row) => row.surface === "app-intent")
		.flatMap((row) => /^intent (\w+)$/.exec(row.name)?.[1] ?? []);
	const check = readFileSync(
		join(root, "scripts/manual/40-check-app-intents.swift"),
		"utf8",
	);
	const run = [...check.matchAll(/^ {4}\("(\w+)", \{$/gm)].map((m) => m[1]);
	expect(offered).toHaveLength(12);
	expect(run.sort()).toEqual(offered.sort());
});
