import { expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

// On a Mac without the Command Line Tools, /usr/bin/git is a shim that opens
// the system dialog offering to install them, and the tab sidebar and the split
// labels run git on their own. GitClient is the one place that names a shim: it
// asks first whether the tools are there, which GitClientTests runs. A shim
// anywhere else in the app is a start without that question.

const SOURCES = [
	"yen-terminal/overlays/macos/Sources",
	"yen-app/inherited/macos/Sources",
];
const GIT_CLIENT = `${SOURCES[0]}/Features/Git/GitClient.swift`;

/** The files in /usr/bin that are the developer-tools shim on a Mac without the tools, as a clean macOS 27 guest held them. */
const SHIMS =
	"DeRez GetFileInfo ResMerger Rez SetFile SplitForks ar as asa bison bm4 c++ c++filt c89 c99 cc clang clang++ clangd cmpdylib codesign_allocate cpp ctags ctf_insert dsymutil dwarfdump dyld_info flex flex++ g++ gatherheaderdoc gcc gcov git git-receive-pack git-shell git-upload-archive git-upload-pack gm4 gnumake gperf hdxml2manxml headerdoc2html indent install_name_tool ld lex libtool lipo lldb llvm-g++ llvm-gcc lorder m4 make mig nm nmedit objdump otool pagestuff pip3 python3 ranlib resolveLinks rpcgen segedit size sourcekit-lsp strings strip swift swiftc unifdef unifdefall vtool xml2man yacc".split(
		" ",
	);

const shim = `(?:${SHIMS.map((s) => s.replaceAll("+", "\\+")).join("|")})`;
/** A shim by its path, by GitClient's constant, or found through PATH: the first word of an argument list or of a shell command string. */
const NAMES_A_SHIM = new RegExp(
	`"/usr/bin/${shim}"|\\bGitClient\\.git\\b|(?:\\barguments:|\\.arguments\\s*=)\\s*\\[\\s*"${shim}"|"-l?c",\\s*"${shim}[ "]`,
);

test("no app source but GitClient names a developer-tools shim", () => {
	const files = SOURCES.flatMap((dir) =>
		(readdirSync(dir, { recursive: true }) as string[])
			.filter((name) => name.endsWith(".swift"))
			.map((name) => join(dir, name)),
	);
	expect(
		files.filter((path) => NAMES_A_SHIM.test(readFileSync(path, "utf8"))),
	).toEqual([GIT_CLIENT]);
});

test("control: each way to name a shim is found, and another tool is not", () => {
	for (const start of [
		'run(executableURL: URL(fileURLWithPath: "/usr/bin/python3"))',
		"HelperProcess.run(GitClient.git, [])",
		'run(executableURL: env, arguments: ["git", "status"])',
		'p.arguments = ["python3", "-c", "pass"]',
		'run(executableURL: sh, arguments: ["-c", "git status"])',
	])
		expect(start).toMatch(NAMES_A_SHIM);
	for (const other of [
		'URL(fileURLWithPath: "/usr/bin/env")',
		'run(executableURL: env, arguments: ["gh", "pr", "view"])',
		'tags(["merge", "git"])',
	])
		expect(other).not.toMatch(NAMES_A_SHIM);
});
