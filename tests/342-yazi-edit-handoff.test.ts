import { afterEach, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
	chmodSync,
	copyFileSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	realpathSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// The file browser's edit key runs `yen-yazi-edit`, which takes the editor
// command apart and builds the editor's arguments with the shared handoff
// helper. YEN 2.000 removes `yen-cli/lib/ide` (_docs/todos.md, IDE removal),
// so the helper lives at `yen-cli/lib/editor-handoff.sh` and the bundle holds
// it at `Contents/Resources/lib/editor-handoff.sh`. Each case runs the wrapper
// from a copy of the bundle's folder shape, with a stand-in editor that
// records its arguments.

const ROOT = join(import.meta.dir, "..");
const WRAPPER = join(ROOT, "yen-terminal/customizations/bin/yen-yazi-edit");
const HELPER = join(ROOT, "yen-cli/lib/editor-handoff.sh");

let dir = "";
afterEach(() => {
	if (dir) rmSync(dir, { recursive: true, force: true });
	dir = "";
});

/** The bundle's `Resources` folder with the wrapper in `bin` and, unless told not to, the helper in `lib`. */
function bundle(withHelper = true): {
	resources: string;
	log: string;
	editor: string;
	target: string;
} {
	dir = realpathSync(mkdtempSync(join(tmpdir(), "yen-yazi-handoff-")));
	const resources = join(dir, "YEN.app/Contents/Resources");
	mkdirSync(join(resources, "bin"), { recursive: true });
	mkdirSync(join(resources, "lib"));
	copyFileSync(WRAPPER, join(resources, "bin/yen-yazi-edit"));
	chmodSync(join(resources, "bin/yen-yazi-edit"), 0o755);
	if (withHelper)
		copyFileSync(HELPER, join(resources, "lib/editor-handoff.sh"));
	const log = join(dir, "argv.log");
	const editor = join(dir, "Editor Bin/stand-in");
	mkdirSync(join(dir, "Editor Bin"));
	writeFileSync(editor, '#!/bin/bash\nprintf "%s\\n" "$@" > "$T_LOG"\n');
	chmodSync(editor, 0o755);
	const target = join(dir, "notes.txt");
	writeFileSync(target, "hello\n");
	return { resources, log, editor, target };
}

function edit(
	resources: string,
	args: string[],
	editorCommand: string,
	log: string,
) {
	return spawnSync(join(resources, "bin/yen-yazi-edit"), args, {
		cwd: dir,
		encoding: "utf8",
		env: {
			EDITOR: editorCommand,
			HOME: "/Users/dev",
			NODE_ENV: "test",
			PATH: "/usr/bin:/bin",
			T_LOG: log,
		},
		timeout: 30_000,
	});
}

describe("yen-yazi-edit in the bundle's folder shape", () => {
	test("opens the file in $EDITOR with its quoted arguments", () => {
		const b = bundle();
		const r = edit(b.resources, [b.target], `"${b.editor}" --wait`, b.log);
		expect({ status: r.status, stderr: r.stderr }).toEqual({
			status: 0,
			stderr: "",
		});
		expect(readFileSync(b.log, "utf8")).toBe(`--wait\n--\n${b.target}\n`);
	});

	test("passes several files after a single end-of-options marker", () => {
		const b = bundle();
		const second = join(dir, "-second.txt");
		writeFileSync(second, "x\n");
		const r = edit(b.resources, [b.target, second], `"${b.editor}"`, b.log);
		expect(r.status).toBe(0);
		expect(readFileSync(b.log, "utf8")).toBe(`--\n${b.target}\n${second}\n`);
	});

	test("gives micro its session flags before the file", () => {
		const b = bundle();
		const micro = join(dir, "Editor Bin/micro");
		copyFileSync(b.editor, micro);
		const r = edit(b.resources, [b.target], `"${micro}"`, b.log);
		expect(r.status).toBe(0);
		expect(readFileSync(b.log, "utf8")).toBe(
			`-ruler\nfalse\n-softwrap\ntrue\n-wordwrap\ntrue\n--\n${b.target}\n`,
		);
	});

	test("fails with the wrapper's message and starts no editor when the helper is missing", () => {
		const b = bundle(false);
		const r = edit(b.resources, [b.target], `"${b.editor}"`, b.log);
		expect({ status: r.status, stderr: r.stderr }).toEqual({
			status: 1,
			stderr: "yen-yazi-edit: shared editor handoff helper is unavailable.\n",
		});
		expect(existsSync(b.log)).toBe(false);
	});
});

describe("the helper's place", () => {
	test("is yen-cli/lib, and the wrapper names no IDE folder", () => {
		expect(existsSync(HELPER)).toBe(true);
		expect(readFileSync(WRAPPER, "utf8")).not.toContain("/ide/");
	});
});
