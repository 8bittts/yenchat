import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
	copyFileSync,
	cpSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

// The file browser's thumbnail helpers (_docs/14-file-browser.md, the row
// IAC-thumbnail-helpers): each turns a file into a PNG whose longest side is
// the given size, and writes nothing for a file it cannot read. The helpers
// are built here by the script the bundle uses, from a copy of their sources.

const root = join(import.meta.dir, "..");
const dir = mkdtempSync(join(tmpdir(), "yen-thumbs-"));
afterAll(() => rmSync(dir, { force: true, recursive: true }));

function must(command: string, args: string[], cwd = dir): void {
	const r = spawnSync(command, args, { cwd, encoding: "utf8" });
	if (r.status !== 0) throw new Error(`${command}: ${r.stdout}${r.stderr}`);
}

const KINDS = ["pdf", "svg", "vid"] as const;
type Kind = (typeof KINDS)[number];

const SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="400" height="100" viewBox="0 0 400 100"><rect width="400" height="100" fill="#c00"/></svg>`;

/** A one-page PDF of 300 by 600 points with a filled box. */
function pdf(): string {
	const draw = "1 0 0 rg 20 20 200 400 re f";
	const objects = [
		"<</Type/Catalog/Pages 2 0 R>>",
		"<</Type/Pages/Kids[3 0 R]/Count 1>>",
		"<</Type/Page/Parent 2 0 R/MediaBox[0 0 300 600]/Contents 4 0 R>>",
		`<</Length ${draw.length}>>stream\n${draw}\nendstream`,
	];
	let text = "%PDF-1.4\n";
	const at = objects.map((o, i) => {
		const offset = text.length;
		text += `${i + 1} 0 obj${o}endobj\n`;
		return offset;
	});
	const entry = (n: number) => `${String(n).padStart(10, "0")} 00000 n \n`;
	return `${text}xref\n0 5\n0000000000 65535 f \n${at.map(entry).join("")}trailer<</Root 1 0 R/Size 5>>\nstartxref\n${text.length}\n%%EOF\n`;
}

beforeAll(() => {
	for (const f of [
		"scripts/lib/build-thumb.sh",
		"yen-cli/lib/macos-version.sh",
		"yen-terminal/overlays/macos/Sources/App/YENMinimumSystemVersion.m",
	]) {
		mkdirSync(dirname(join(dir, f)), { recursive: true });
		copyFileSync(join(root, f), join(dir, f));
	}
	for (const f of ["yen-thumbcommon", ...KINDS.map((k) => `yen-${k}thumb`)])
		cpSync(join(root, f), join(dir, f), {
			filter: (p) =>
				!p.includes("/.eval") &&
				!/\/yen-\w+thumb$/.test(p.slice(join(root, f).length)),
			recursive: true,
		});
	for (const k of KINDS)
		must("/bin/bash", [join(dir, `yen-${k}thumb/build.sh`)]);
	writeFileSync(join(dir, "good.svg"), SVG);
	writeFileSync(join(dir, "good.pdf"), pdf());
	must("/usr/bin/swiftc", [
		"-parse-as-library",
		"-o",
		join(dir, "make-video"),
		join(dir, "yen-vidthumb/make-fixtures.swift"),
	]);
	mkdirSync(join(dir, "video"));
	must(join(dir, "make-video"), [join(dir, "video")]);
	copyFileSync(join(dir, "video/landscape.mp4"), join(dir, "good.mp4"));
}, 180_000);

const EXTENSION: Record<Kind, string> = { pdf: "pdf", svg: "svg", vid: "mp4" };
/** How each helper is told that the longest side is 200. */
const LIMIT: Record<Kind, string[]> = {
	pdf: ["--max-width", "200", "--max-height", "200"],
	svg: ["--max-dimension", "200"],
	vid: ["--max-width", "200", "--max-height", "200"],
};
const run = (kind: Kind, input: string, output: string) =>
	spawnSync(
		join(dir, `yen-${kind}thumb/yen-${kind}thumb`),
		[input, output, ...LIMIT[kind]],
		{ cwd: dir, encoding: "utf8", timeout: 30_000 },
	);

/** Width and height of a PNG file, from its header. */
function size(path: string): [number, number] {
	const data = readFileSync(path);
	expect(data.subarray(0, 8).toString("latin1")).toBe("\x89PNG\r\n\x1a\n");
	return [data.readUInt32BE(16), data.readUInt32BE(20)];
}

/** Each input's shape with its longest side at 200. */
const EXPECTED: Record<Kind, [number, number]> = {
	pdf: [100, 200],
	svg: [200, 50],
	vid: [200, 113],
};

for (const kind of KINDS)
	describe(`yen-${kind}thumb`, () => {
		test("writes a PNG in the shape of its input", () => {
			const output = join(dir, `${kind}/out.png`);
			const r = run(kind, join(dir, `good.${EXTENSION[kind]}`), output);
			expect(r.status, r.stderr).toBe(0);
			const [w, h] = size(output);
			const [ew, eh] = EXPECTED[kind];
			expect(Math.abs(w - ew)).toBeLessThanOrEqual(1);
			expect(Math.abs(h - eh)).toBeLessThanOrEqual(1);
		});

		test("fails on a malformed, an empty and a missing file and writes nothing", () => {
			const bad = join(dir, `bad.${EXTENSION[kind]}`);
			const good = readFileSync(join(dir, `good.${EXTENSION[kind]}`));
			for (const data of [
				Buffer.from("no such format"),
				Buffer.alloc(0),
				good.subarray(0, 24),
			]) {
				writeFileSync(bad, data);
				const output = join(dir, `${kind}-bad.png`);
				const r = run(kind, bad, output);
				expect([data.length, r.status === 0]).toEqual([data.length, false]);
				expect(r.signal).toBeNull();
				// The file is refused, not the command line.
				expect(r.stderr).not.toContain("Usage:");
				expect(existsSync(output)).toBe(false);
			}
			const none = run(kind, join(dir, "none"), join(dir, "none.png"));
			expect(none.status).not.toBe(0);
			expect(existsSync(join(dir, "none.png"))).toBe(false);
		});
	});
