import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { spawn, spawnSync } from "node:child_process";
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

/** A one-page PDF of 300 by 600 points that draws `draw`; form N draws form N - 1. */
function pdf(draw = "1 0 0 rg 20 20 200 400 re f", forms = 0): string {
	const stream = (dictionary: string, content: string) =>
		`<<${dictionary}/Length ${content.length}>>stream\n${content}\nendstream`;
	const uses = (form: number) => `/Resources<</XObject<</X ${form} 0 R>>>>`;
	const form = "/Type/XObject/Subtype/Form/BBox[0 0 300 600]";
	const objects = [
		"<</Type/Catalog/Pages 2 0 R>>",
		"<</Type/Pages/Kids[3 0 R]/Count 1>>",
		`<</Type/Page/Parent 2 0 R/MediaBox[0 0 300 600]${forms > 0 ? uses(4 + forms) : ""}/Contents 4 0 R>>`,
		stream("", forms > 0 ? "/X Do" : draw),
		...Array.from({ length: forms }, (_, n) =>
			n === 0
				? stream(form, draw)
				: stream(form + uses(4 + n), "/X Do ".repeat(10)),
		),
	];
	let text = "%PDF-1.4\n";
	const at = objects.map((o, i) => {
		const offset = text.length;
		text += `${i + 1} 0 obj${o}endobj\n`;
		return offset;
	});
	const entry = (n: number) => `${String(n).padStart(10, "0")} 00000 n \n`;
	const size = objects.length + 1;
	return `${text}xref\n0 ${size}\n0000000000 65535 f \n${at.map(entry).join("")}trailer<</Root 1 0 R/Size ${size}>>\nstartxref\n${text.length}\n%%EOF\n`;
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

/** 8 levels, each drawing the one below it 10 times: 100 million boxes. */
const ENDLESS_SVG = `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="100" height="100"><defs><rect id="g0" width="1" height="1"/>${Array.from(
	{ length: 8 },
	(_, n) => `<g id="g${n + 1}">${`<use xlink:href="#g${n}"/>`.repeat(10)}</g>`,
).join("")}</defs><use xlink:href="#g8"/></svg>`;

/**
 * Holds 2.5 GB as the system counts it, and then does nothing. It maps one
 * file of 64 MB 40 times, so the Mac gives up only those 64 MB.
 */
const HOLD_SWIFT = `import Foundation

@main enum Hold {
    static func main() {
        let bytes = 64 << 20
        let file = open("held", O_RDWR | O_CREAT, 0o600)
        ftruncate(file, off_t(bytes))
        var sum = 0
        for _ in 0..<40 {
            let held = mmap(nil, bytes, PROT_READ, MAP_SHARED, file, 0)!
            for page in stride(from: 0, to: bytes, by: Int(getpagesize())) {
                sum += held.load(fromByteOffset: page, as: Int.self)
            }
        }
        print(sum)
        ThumbCommon.limitWork()
        while true { sleep(1) }
    }
}
`;

const TOO_MUCH_MEMORY = "Error: the file needs too much memory";
const TOO_LONG = "Error: the file takes too long to draw";

describe("a small file that asks for endless work", () => {
	/** How a program ended, or "still running" when it had to be stopped here. */
	const ends = (program: string, args: string[] = []) => {
		const child = spawn(join(dir, program), args, {
			cwd: dir,
			stdio: ["ignore", "ignore", "pipe"],
		});
		let message = "";
		child.stderr.on("data", (data) => {
			message += data;
		});
		const stop = setTimeout(() => child.kill("SIGKILL"), 40_000);
		return new Promise<{ ended: unknown; message?: string }>((done) => {
			child.on("close", (status, signal) => {
				clearTimeout(stop);
				done({
					ended: signal ? "still running" : status,
					message: message.trim().split("\n").at(-1),
				});
			});
		});
	};
	const draws = async (kind: Kind, input: string, content: string) => {
		writeFileSync(join(dir, input), content);
		const output = join(dir, `${input}.png`);
		const end = await ends(`yen-${kind}thumb/yen-${kind}thumb`, [
			join(dir, input),
			output,
			...LIMIT[kind],
		]);
		return { ...end, wrote: existsSync(output) };
	};

	test("is given up before it takes the Mac's memory or keeps a preview worker", async () => {
		const [svg, endless] = await Promise.all([
			draws("svg", "endless.svg", ENDLESS_SVG),
			draws("pdf", "endless.pdf", pdf("0 0 1 1 re f", 12)),
		]);
		// The SVG passes both limits, and the Mac's load decides which comes first.
		expect([TOO_MUCH_MEMORY, TOO_LONG]).toContain(svg.message as string);
		expect(svg).toEqual({ ended: 1, message: svg.message, wrote: false });
		// The PDF needs little memory, so only the time can end it.
		expect(endless).toEqual({ ended: 1, message: TOO_LONG, wrote: false });
	}, 60_000);

	test("is given up for its memory alone, however little time it took", async () => {
		writeFileSync(join(dir, "hold.swift"), HOLD_SWIFT);
		must("/usr/bin/swiftc", [
			"-O",
			"-parse-as-library",
			"-o",
			join(dir, "hold"),
			join(dir, "hold.swift"),
			join(dir, "yen-thumbcommon/ThumbCommon.swift"),
		]);
		// The memory is held before the clock starts, and is looked at first.
		expect(await ends("hold")).toEqual({ ended: 1, message: TOO_MUCH_MEMORY });
	}, 180_000);
});
