import {
	afterAll,
	beforeAll,
	describe,
	expect,
	setDefaultTimeout,
	test,
} from "bun:test";
import { spawnSync } from "node:child_process";
import {
	chmodSync,
	copyFileSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	realpathSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// The file browser's edit key runs `yen-yazi-edit`, which sources
// `lib/editor-handoff.sh`. A Mac without the developer tools has
// `/usr/bin/python3`, `/usr/bin/git` and the other developer commands only as
// stubs that open the install dialog, so the edit key may use only programs
// of the base system. Each case runs the wrapper from the bundle's folder
// shape with no inherited environment: stand-in editors first on PATH, then
// trap programs that record any call, then the system folders, and
// DEVELOPER_DIR set to a missing folder so a developer stub fails as it does
// on such a Mac. The stand-in editors record their argv NUL-separated, so a
// file name with a newline is compared exactly.

setDefaultTimeout(60_000);

const ROOT = join(import.meta.dir, "..");
const WRAPPER = join(ROOT, "yen-terminal/customizations/bin/yen-yazi-edit");
const HELPER = join(ROOT, "yen-cli/lib/editor-handoff.sh");
const SYSTEM_PATH = "/usr/bin:/bin:/usr/sbin:/sbin";
const TRAPPED = [
	"python3",
	"python",
	"perl",
	"ruby",
	"git",
	"xcrun",
	"osascript",
	"node",
	"bun",
];
const EDITORS = [
	"vi",
	"code",
	"zed",
	"hx",
	"micro",
	"nvim",
	"nvr",
	"xed",
	"open",
];

let dir = "";
let wrapper = "";
let stubs = "";
let traps = "";
let spaced = "";
let work = "";
/** A decomposed accent, as macOS stores a name typed with one. */
const ACCENTED_DIR = "Re\u0301dacteur l'e\u0301te\u0301";

/** Hostile names, each created as a real file in the work folder. */
const NAMES = [
	"plain.txt",
	"with space.txt",
	`it's "quoted".txt`,
	"new\nline.txt",
	"trailing newline\n",
	"tab\there.txt",
	"-dash.txt",
	"--",
	"Cafe\u0301 e\u0301te\u0301.txt",
	"$(touch PWNED) `touch PWNED2` *.txt",
	"back\\slash.txt",
	"name:12",
	"name:12:3",
];

beforeAll(() => {
	dir = realpathSync(mkdtempSync(join(tmpdir(), "yen-yazi-edit-base-")));
	const resources = join(dir, "YEN.app/Contents/Resources");
	mkdirSync(join(resources, "bin"), { recursive: true });
	mkdirSync(join(resources, "lib"));
	wrapper = join(resources, "bin/yen-yazi-edit");
	copyFileSync(WRAPPER, wrapper);
	chmodSync(wrapper, 0o755);
	copyFileSync(HELPER, join(resources, "lib/editor-handoff.sh"));

	stubs = join(dir, "stubs");
	traps = join(dir, "traps");
	spaced = join(dir, "Editor Bin");
	work = join(dir, "work");
	for (const d of [stubs, traps, spaced, work, join(work, "sub")]) mkdirSync(d);
	const recorder =
		'#!/bin/sh\n: > "$T_LOG"\nfor a in "$0" "$@"; do printf "%s\\0" "$a" >> "$T_LOG"; done\n';
	for (const name of EDITORS) {
		writeFileSync(join(stubs, name), recorder);
		chmodSync(join(stubs, name), 0o755);
	}
	writeFileSync(join(spaced, "my editor"), recorder);
	chmodSync(join(spaced, "my editor"), 0o755);
	mkdirSync(join(dir, ACCENTED_DIR));
	writeFileSync(join(dir, ACCENTED_DIR, "e\u0301diteur"), recorder);
	chmodSync(join(dir, ACCENTED_DIR, "e\u0301diteur"), 0o755);
	for (const name of TRAPPED) {
		writeFileSync(
			join(traps, name),
			`#!/bin/sh\nprintf '%s\\n' "${name}" >> "$TRAP_LOG"\nexit 99\n`,
		);
		chmodSync(join(traps, name), 0o755);
	}
	for (const name of NAMES) writeFileSync(join(work, name), "x\n");
});

afterAll(() => {
	if (dir) rmSync(dir, { recursive: true, force: true });
});

type Run = {
	status: number | null;
	stderr: string;
	argv: string[] | null;
	trapped: string[];
};

function run(
	args: string[],
	editor: string | undefined,
	extraEnv: Record<string, string> = {},
): Run {
	const log = join(dir, "argv.log");
	const trapLog = join(dir, "trap.log");
	rmSync(log, { force: true });
	writeFileSync(trapLog, "");
	const env: Record<string, string> = {
		PATH: `${stubs}:${traps}:${SYSTEM_PATH}`,
		DEVELOPER_DIR: "/var/empty/yen-no-developer-tools",
		HOME: "/Users/dev",
		LANG: "en_US.UTF-8",
		T_LOG: log,
		TRAP_LOG: trapLog,
		...extraEnv,
	};
	if (editor !== undefined) env.EDITOR = editor;
	const r = spawnSync(
		"/usr/bin/env",
		[
			"-i",
			...Object.entries(env).map(([k, v]) => `${k}=${v}`),
			wrapper,
			...args,
		],
		{
			cwd: work,
			encoding: "utf8",
			timeout: 30_000,
		},
	);
	const argv = existsSync(log)
		? readFileSync(log, "utf8").split("\0").slice(0, -1)
		: null;
	const trapped = readFileSync(trapLog, "utf8").split("\n").filter(Boolean);
	return { status: r.status, stderr: r.stderr, argv, trapped };
}

const abs = (name: string) => join(work, name);
const stub = (name: string) => join(stubs, name);

/** A run that opened its files with this argv and called no trapped program. */
const opened = (argv: string[]): Run => ({
	status: 0,
	stderr: "",
	argv,
	trapped: [],
});
/** A run that failed with this message and started no editor. */
const refused = (message: string): Run => ({
	status: 1,
	stderr: `yen-yazi-edit: ${message}\n`,
	argv: null,
	trapped: [],
});

test("the edit key opens any file name in the default editor with base-system programs only", () => {
	for (const name of NAMES)
		expect(run([abs(name)], undefined)).toEqual(
			opened([stub("vi"), "--", abs(name)]),
		);
	expect(readdirSync(work).sort()).toEqual([...NAMES, "sub"].sort());
});

test("fails with the wrapper's message and starts no editor when the helper is missing", () => {
	const helper = join(dir, "YEN.app/Contents/Resources/lib/editor-handoff.sh");
	rmSync(helper);
	try {
		expect(run([abs("plain.txt")], undefined)).toEqual(
			refused("shared editor handoff helper is unavailable."),
		);
	} finally {
		copyFileSync(HELPER, helper);
	}
});

test("the edit key loads its own bundle's helper, not another copy's", () => {
	const other = join(dir, "other-lib");
	mkdirSync(other);
	writeFileSync(join(other, "editor-handoff.sh"), "exit 7\n");
	const r = run([abs("plain.txt")], undefined, { YEN_LIB: other });
	expect([r.status, r.argv]).toEqual([0, [stub("vi"), "--", abs("plain.txt")]]);
});

describe("editor command parsing keeps quoted argv and evaluates nothing", () => {
	test("opens the file in $EDITOR with its quoted arguments", () => {
		const editor = join(spaced, "my editor");
		expect(run([abs("with space.txt")], `"${editor}" --wait`)).toEqual(
			opened([editor, "--wait", "--", abs("with space.txt")]),
		);
	});

	test("quotes, escapes, tabs and newlines follow POSIX shell words, and metacharacters stay literal", () => {
		const accented = join(dir, ACCENTED_DIR, "e\u0301diteur");
		const cases: [string, string[]][] = [
			[
				`vi -c 'set ft=a b' "x\\ y" "q\\"r" "s\\\\t" u\\ v '' ""`,
				[stub("vi"), "-c", "set ft=a b", "x\\ y", 'q"r', "s\\t", "u v", "", ""],
			],
			[`"${accented}" -n`, [accented, "-n"]],
			["vi\t-a\n-b  ", [stub("vi"), "-a", "-b"]],
			[
				`vi ; touch ${abs("SIDE")} $(touch ${abs("SIDE2")})`,
				[stub("vi"), ";", "touch", abs("SIDE"), "$(touch", `${abs("SIDE2")})`],
			],
		];
		for (const [editor, argv] of cases)
			expect(run([abs("plain.txt")], editor)).toEqual(
				opened([...argv, "--", abs("plain.txt")]),
			);
		expect(existsSync(abs("SIDE"))).toBe(false);
		expect(existsSync(abs("SIDE2"))).toBe(false);
	});

	test("fails closed on an open quote, a trailing backslash and blanks", () => {
		for (const editor of [
			`"unterminated`,
			`'unterminated`,
			"trailing\\",
			"   ",
		])
			expect({ editor, ...run([abs("plain.txt")], editor) }).toEqual({
				editor,
				...refused("Unable to parse editor command."),
			});
	});
});

describe("each editor family gets its argument shape", () => {
	const target = "-dash.txt";

	test("code, zed, helix, vim, xcode, an app opened with open -a, and nvr", () => {
		const nvim = { NVIM: "/tmp/nvim.sock" };
		const cases: [string, string[], Record<string, string>?][] = [
			["code -w", ["code", "-w"]],
			["zed", ["zed"]],
			["hx", ["hx"]],
			["nvim", ["nvim", "--"]],
			["xed -w", ["xed"]],
			[`open -a "Visual Studio Code"`, ["open", "-a", "Visual Studio Code"]],
			// Without a running Neovim, nvr falls back to nvim.
			["nvr --remote-wait", ["nvim", "--remote-wait", "--"]],
			["nvr --remote-wait", ["nvr", "--remote-wait", "--"], nvim],
		];
		for (const [editor, [name = "", ...rest], env] of cases)
			expect({ editor, ...run([abs(target)], editor, env) }).toEqual({
				editor,
				...opened([stub(name), ...rest, abs(target)]),
			});
	});

	test("gives micro its session flags before the file", () => {
		expect(run([abs(target)], "micro")).toEqual(
			opened([
				stub("micro"),
				"-ruler",
				"false",
				"-softwrap",
				"true",
				"-wordwrap",
				"true",
				"--",
				abs(target),
			]),
		);
	});
});

describe("targets", () => {
	test("a relative name becomes the absolute path in the working folder", () => {
		const r = run(["-dash.txt"], "vi");
		expect(r.argv).toEqual([stub("vi"), "--", abs("-dash.txt")]);
	});

	test("a path with dot-dot after a link opens the file that path names", () => {
		// The parent of a linked folder is where the link leads, so removing the
		// parts as text names another file.
		mkdirSync(join(dir, "elsewhere/inner"), { recursive: true });
		writeFileSync(join(dir, "elsewhere/beside.txt"), "x\n");
		symlinkSync(join(dir, "elsewhere/inner"), join(work, "link"));
		const path = `${work}/link/../beside.txt`;
		expect(run([path], "zed")).toEqual(opened([stub("zed"), path]));
	});

	test("a name that looks like a line number opens as itself", () => {
		for (const name of ["name:12", "name:12:3"]) {
			expect(run([abs(name)], "code").argv).toEqual([stub("code"), abs(name)]);
		}
	});

	test("passes several files after a single end-of-options marker", () => {
		const r = run([abs("plain.txt"), abs("new\nline.txt")], "vi");
		expect(r.argv).toEqual([
			stub("vi"),
			"--",
			abs("plain.txt"),
			abs("new\nline.txt"),
		]);
	});

	test("a missing file or editor program fails with its name and starts no editor", () => {
		expect(run([abs("absent.txt")], "vi")).toEqual(
			refused(`Invalid editor target: ${abs("absent.txt")}`),
		);
		expect(run([abs("plain.txt")], "no-such-editor --flag")).toEqual(
			refused("Configured editor launcher is unavailable: no-such-editor"),
		);
	});
});
