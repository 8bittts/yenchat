import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Space previews a file and never runs it. macOS gives TypeScript's .ts and
// .mts the type of an MPEG transport stream, so the helper reads the content:
// source text gets a text preview, and a video still goes to its player.

const HELPER = join(
	import.meta.dir,
	"../yen-terminal/customizations/bin/yen-quicklook",
);
let root: string;
let tmp: string;
beforeEach(() => {
	root = mkdtempSync(join(tmpdir(), "yen-quicklook-"));
	tmp = join(root, "tmp");
	mkdirSync(tmp);
	mkdirSync(join(root, "bin"));
});
afterEach(() => rmSync(root, { force: true, recursive: true }));

/** Runs the helper on a file with stand-ins for every program that shows a window. */
function look(
	name: string,
	content: string | Buffer,
	over: { status?: number; tree?: string } = {},
) {
	const file = join(root, name);
	const log = join(root, "log");
	writeFileSync(file, content);
	const stub = (tool: string, body: string) =>
		writeFileSync(join(root, "bin", tool), `#!/bin/sh\n${body}\n`, {
			mode: 0o755,
		});
	const record = (tool: string) =>
		`{ printf '%s' ${tool}; printf '|%s' "$@"; echo; } >> '${log}'`;
	stub("open", record("open"));
	stub("mdls", `printf '%s' '${over.tree ?? "public.data"}'`);
	stub(
		"qlmanage",
		`${record("qlmanage")}\nfor f; do :; done\ncat "$f" > '${root}/seen'\nexit ${over.status ?? 0}`,
	);
	const r = spawnSync(HELPER, [file], {
		encoding: "utf8",
		env: {
			NODE_ENV: "test",
			PATH: `${root}/bin:/usr/bin:/bin`,
			TMPDIR: tmp,
		},
	});
	const seen = join(root, "seen");
	return {
		calls: existsSync(log)
			? readFileSync(log, "utf8")
					.trimEnd()
					.split("\n")
					.map((l) => l.split("|"))
			: [],
		file,
		seen: existsSync(seen) ? readFileSync(seen, "utf8") : null,
		status: r.status,
	};
}

const MOVIE = '("public.mpeg-2-transport-stream", "public.movie")';
/** 2 packets of a transport stream: sync byte, header, stuffing. */
const packet = Buffer.alloc(188, 0xff);
packet.set([0x47, 0x40, 0x00, 0x10, 0x00]);
const STREAM = Buffer.concat([packet, packet]);

describe("yen-quicklook", () => {
	test("previews TypeScript source as text and leaves no copy", () => {
		const source = "Get();\nexport const é = 1;\n";
		for (const name of ["a b.ts", "-c.mts", "D.TS"]) {
			const r = look(name, source, { tree: MOVIE });
			const [call] = r.calls.slice(-1);
			expect([name, r.status, call?.[0], call?.[1]]).toEqual([
				name,
				0,
				"qlmanage",
				"-p",
			]);
			// The name's last extension decides the type that Quick Look uses.
			expect(call?.at(-1)).toEndWith(`/${name}.txt`);
			expect(r.calls.map((c) => c[0])).not.toContain("open");
			expect(r.seen).toBe(source);
			expect(readdirSync(tmp)).toEqual([]);
		}
	});

	test("opens a transport stream in its player", () => {
		for (const name of ["film.ts", "film.mts"]) {
			const r = look(name, STREAM, { tree: MOVIE });
			expect(r.calls.at(-1)).toEqual(["open", "--", r.file]);
			expect(r.seen).toBeNull();
		}
	});

	test("shows a file in Finder, and never opens it, when Quick Look fails", () => {
		const r = look("run.command", "#!/bin/sh\n", { status: 1 });
		expect(r.calls).toEqual([
			["qlmanage", "-p", "--", r.file],
			["open", "-R", "--", r.file],
		]);
	});
});
