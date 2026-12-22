import { expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";

// The native lanes run on a Mac that a person is using. A test that writes the
// general pasteboard replaces what that person copied, and a run that dies
// before its cleanup never puts it back. So a native test uses a pasteboard of
// its own; it may only read the general one's change count.

const root = join(import.meta.dir, "..");
const files = spawnSync("git", ["ls-files", "-z", "*.swift"], {
	cwd: root,
	encoding: "utf8",
})
	.stdout.split("\0")
	.filter((f) => f.includes("/Tests/"))
	.map((f) => ({ f, text: readFileSync(join(root, f), "utf8") }));

test("no native test uses the user's clipboard", () => {
	expect(files.length).toBeGreaterThan(100);
	const uses = files.flatMap(({ f, text }) =>
		text
			.split("\n")
			.map((line, i) => ({ line, at: `${f}:${i + 1}` }))
			.filter(({ line }) =>
				/NSPasteboard\.(general|find)\b(?!\.changeCount)|NSPasteboard\(name: \.(general|find)\)/.test(
					line,
				),
			)
			.map(({ at }) => at),
	);
	expect(uses).toEqual([]);
});

test("every object of a native test that pastes a transcript gets its pasteboard", () => {
	const made = files.flatMap(({ f, text }) =>
		text
			.split(/\bDictation(?:Controller|InsertionCoordinator)\(/)
			.slice(1)
			.map((rest) => /^\n.*?\n\s*\)\n|^[^\n]*/s.exec(rest)?.[0] ?? "")
			.map((given) => ({ f, own: /^\s*pasteboard: /m.test(given) })),
	);
	expect(made.length).toBeGreaterThan(0);
	expect(made.filter((m) => !m.own)).toEqual([]);
});
