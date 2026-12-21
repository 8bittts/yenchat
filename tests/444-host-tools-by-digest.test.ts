import { afterAll, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import {
	chmodSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	renameSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { toolsFolder } from "../scripts/rebuild/54-tracked-build";
import {
	candidateHostTools,
	movedHostTools,
	pinnedHostTools,
} from "../scripts/rebuild/lib/candidate-root-build";

// Homebrew keeps each revision of a formula in its own folder, so a revision
// bump moves a tool whose bytes stay the same. The candidate build identifies
// a tool by its digest at the path it has today, and never rewrites the pin.

const PIN = "rebuild/build/candidate/host-tools-trace.json";
const temps: string[] = [];
afterAll(() => {
	for (const dir of temps) rmSync(dir, { recursive: true, force: true });
});

const script = (version: string, bytes = "") =>
	`#!/bin/sh\n${bytes}cat "$(dirname "$0")/../version" 2>/dev/null || echo ${version}\n`;

/** A Homebrew prefix and a checkout whose pin names revision 1 of `tool`. */
function mac() {
	const dir = mkdtempSync(join(tmpdir(), "yen-host-tools-"));
	temps.push(dir);
	const keg = (revision: string) => join(dir, "Cellar/tool", revision);
	const install = (revision: string, text = script("tool 1.0")) => {
		const real = join(keg(revision), "bin/tool");
		mkdirSync(dirname(real), { recursive: true });
		writeFileSync(real, text);
		chmodSync(real, 0o755);
		const link = join(dir, "bin/tool");
		mkdirSync(dirname(link), { recursive: true });
		rmSync(link, { force: true });
		symlinkSync(real, link);
		return real;
	};
	const first = install("1.0_1");
	const pin = {
		tools: [
			{
				name: "tool",
				path: first,
				sha256: createHash("sha256").update(readFileSync(first)).digest("hex"),
				version: "tool 1.0",
			},
		],
	};
	mkdirSync(dirname(join(dir, PIN)), { recursive: true });
	writeFileSync(join(dir, PIN), JSON.stringify(pin));
	const brew = join(dir, "bin");
	return {
		dir,
		first,
		install,
		drop: (revision: string) => rmSync(keg(revision), { recursive: true }),
		version: (revision: string, line: string) =>
			writeFileSync(join(keg(revision), "version"), `${line}\n`),
		find: () => candidateHostTools(dir, brew),
		wrapper: () =>
			readFileSync(
				join(toolsFolder(join(dir, "work"), dir, brew), "tool"),
				"utf8",
			),
		pin: () => readFileSync(join(dir, PIN), "utf8"),
	};
}

describe("a pinned host tool", () => {
	test("runs from its pinned path while the bytes there match", () => {
		const m = mac();
		expect(m.find()[0]?.path).toBe(m.first);
		expect(movedHostTools(m.dir, m.find())).toEqual([]);
	});

	test("runs from the path a revision bump gave it, and the pin stays as it was", () => {
		const m = mac();
		const pin = m.pin();
		const second = m.install("1.0_2");
		m.drop("1.0_1");
		const [found] = m.find();
		expect(found?.path.endsWith("/Cellar/tool/1.0_2/bin/tool")).toBe(true);
		expect(m.wrapper()).toContain("/Cellar/tool/1.0_2/bin/tool");
		expect(movedHostTools(m.dir, m.find())).toEqual([
			`tool runs from ${found?.path}, pinned at ${m.first} with the same digest`,
		]);
		expect(second.endsWith("1.0_2/bin/tool")).toBe(true);
		expect(m.pin()).toBe(pin);
	});

	test("fails when its new path holds other bytes", () => {
		const m = mac();
		m.install("1.1", script("tool 1.0", "# other\n"));
		m.drop("1.0_1");
		expect(m.find).toThrow(
			/host tool tool: .*1\.0_1\/bin\/tool is missing; .*1\.1\/bin\/tool has another digest/,
		);
		expect(m.wrapper).toThrow("has another digest");
	});

	test("fails when the same launcher now reports another version", () => {
		const m = mac();
		m.install("1.1");
		m.version("1.1", "tool 1.1");
		m.drop("1.0_1");
		expect(m.find).toThrow('reports "tool 1.1", not "tool 1.0"');
	});

	test("fails when no tool of its name is left", () => {
		const m = mac();
		m.drop("1.0_1");
		expect(m.find).toThrow(
			`host tool tool: ${m.first} is missing; no tool of that name on this Mac`,
		);
	});

	test("fails without a pin, whatever the Mac holds", () => {
		const m = mac();
		renameSync(join(m.dir, PIN), join(m.dir, "away.json"));
		expect(m.find).toThrow(PIN);
	});
});

test("the committed pin holds a digest and a version for each tool", () => {
	const tools = pinnedHostTools();
	expect(tools.map((t) => t.name)).toEqual([
		"git",
		"msgfmt",
		"msgunfmt",
		"node",
		"python3",
	]);
	for (const t of tools) {
		expect(t.sha256).toMatch(/^[0-9a-f]{64}$/);
		expect(t.version.length).toBeGreaterThan(3);
	}
});
