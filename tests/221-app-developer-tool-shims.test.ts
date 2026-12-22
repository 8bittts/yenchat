import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

// On a Mac without the Command Line Tools, /usr/bin/git is a shim that opens
// the system dialog offering to install them. The source rule: on such a Mac, the app must not
// start a /usr/bin developer-tools shim on its own (the tab sidebar's git
// status, the split labels' worktree names). Every process start whose
// executable is a shim path, a constant holding one, or a local copy of such
// a constant must follow, in the same function, a `developerToolsInstalled()`
// call. A shim reached by name counts too: an argument list that starts with
// a shim name (`/usr/bin/env git`), and a shell command string that does
// (`/bin/sh -c "git status"`). User-invoked features, where git is a stated requirement, are listed
// below with the reason.

const SOURCES = "yen-terminal/overlays/macos/Sources";
const GUARD = "developerToolsInstalled()";

/**
 * Sites the user starts on purpose: `<file>#<function>` and why the dialog is acceptable there.
 * Empty since the review workspaces left the app: no shim start is exempt.
 */
const USER_INVOKED: Record<string, string> = {};

/** The files in /usr/bin that are the developer-tools shim on a Mac without the tools, as a clean macOS 27 guest held them. */
const SHIMS =
	"DeRez GetFileInfo ResMerger Rez SetFile SplitForks ar as asa bison bm4 c++ c++filt c89 c99 cc clang clang++ clangd cmpdylib codesign_allocate cpp ctags ctf_insert dsymutil dwarfdump dyld_info flex flex++ g++ gatherheaderdoc gcc gcov git git-receive-pack git-shell git-upload-archive git-upload-pack gm4 gnumake gperf hdxml2manxml headerdoc2html indent install_name_tool ld lex libtool lipo lldb llvm-g++ llvm-gcc lorder m4 make mig nm nmedit objdump otool pagestuff pip3 python3 ranlib resolveLinks rpcgen segedit size sourcekit-lsp strings strip swift swiftc unifdef unifdefall vtool xml2man yacc".split(
		" ",
	);

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

interface Violation {
	site: string;
	line: number;
}

function lineOf(text: string, index: number): number {
	return text.slice(0, index).split("\n").length;
}

function enclosingFunction(
	text: string,
	index: number,
): { name: string; start: number } {
	const before = text.slice(0, index);
	const matches = [...before.matchAll(/\bfunc\s+([A-Za-z_][A-Za-z0-9_]*)/g)];
	const last = matches.at(-1);
	return last
		? { name: last[1] ?? "?", start: last.index ?? 0 }
		: { name: "?", start: 0 };
}

const IDENT = "([A-Za-z_][A-Za-z0-9_]*)";
const QUALIFIER = "(?:(?:Self|self|[A-Z][A-Za-z0-9_]*)\\.)?";

/** Names declared `let|var <name> [: URL|String] = <value>` in `text`. */
function declaredAs(text: string, value: string): string[] {
	const pattern = new RegExp(
		`\\b(?:let|var)\\s+${IDENT}\\s*(?::\\s*(?:URL|String))?\\s*=\\s*${value}`,
		"g",
	);
	return [...text.matchAll(pattern)].flatMap((m) => (m[1] ? [m[1]] : []));
}

/** The constants plus every local copy of one in `text`, followed transitively. */
function localNames(text: string, constants: Set<string>): Set<string> {
	const names = new Set(constants);
	let size = -1;
	while (names.size > 0 && names.size !== size) {
		size = names.size;
		const alt = [...names].map(esc).join("|");
		for (const name of declaredAs(text, `${QUALIFIER}(?:${alt})\\b`))
			names.add(name);
	}
	return names;
}

/** Every unguarded shim process start in `files` (relative path to source text). */
function unguardedShimStarts(
	files: Record<string, string>,
	shims: string[],
	userInvoked: Record<string, string>,
): Violation[] {
	const path = `"/usr/bin/(?:${shims.map(esc).join("|")})"`;
	const literal = `(?:URL\\(fileURLWithPath:\\s*${path}\\)|${path})`;
	// Constants that hold a shim, usable from any file.
	const constants = new Set(
		Object.values(files).flatMap((text) => declaredAs(text, literal)),
	);
	// A shim found through PATH: the first word of an argument list, or of a
	// shell command string after `-c` or `-lc`.
	const names = shims.map(esc).join("|");
	const byName = new RegExp(
		`(?:\\barguments:|\\.arguments\\s*=)\\s*\\[\\s*"(?:${names})"|"-l?c",\\s*"(?:${names})[ "]`,
		"g",
	);
	const out: Violation[] = [];
	for (const [path, text] of Object.entries(files)) {
		const alt = [...localNames(text, constants)].map(esc).join("|");
		const value = alt ? `(?:${literal}|${QUALIFIER}(?:${alt})\\b)` : literal;
		const start = new RegExp(
			`(?:\\bexecutableURL:|\\.executableURL\\s*=|\\bHelperProcess\\.run\\()\\s*${value}`,
			"g",
		);
		for (const m of [...text.matchAll(start), ...text.matchAll(byName)]) {
			const index = m.index ?? 0;
			const fn = enclosingFunction(text, index);
			const site = `${path}#${fn.name}`;
			const guarded = text.slice(fn.start, index).includes(GUARD);
			if (!userInvoked[site] && !guarded)
				out.push({ site, line: lineOf(text, index) });
		}
	}
	return out;
}

function swiftSources(dir: string, root = dir): Record<string, string> {
	const out: Record<string, string> = {};
	for (const entry of readdirSync(dir, { withFileTypes: true })) {
		const full = join(dir, entry.name);
		if (entry.isDirectory()) Object.assign(out, swiftSources(full, root));
		else if (entry.name.endsWith(".swift"))
			out[full.slice(root.length + 1)] = readFileSync(full, "utf8");
	}
	return out;
}

describe("the app starts no developer-tools shim on its own", () => {
	test("every automatic shim start in the overlay sources follows the availability check", () => {
		const files = swiftSources(SOURCES);
		expect(Object.keys(files).length).toBeGreaterThan(100);
		const violations = unguardedShimStarts(files, SHIMS, USER_INVOKED);
		expect(violations.map((v) => `${v.site}:${v.line}`)).toEqual([]);
	});

	test("negative controls: the scan reports an unguarded start and accepts a guarded one", () => {
		const shims = ["git", "python3"];
		const unguarded = `struct A {
    func load() {
        run(executableURL: URL(fileURLWithPath: "/usr/bin/git"))
    }
}`;
		const guarded = `struct A {
    func load() {
        guard developerToolsInstalled() else { return }
        run(executableURL: URL(fileURLWithPath: "/usr/bin/git"))
    }
}`;
		const guardAfter = `struct A {
    func load() {
        run(executableURL: URL(fileURLWithPath: "/usr/bin/git"))
        _ = developerToolsInstalled()
    }
}`;
		const viaConstant = `struct A {
    static let gitURL = URL(fileURLWithPath: "/usr/bin/git")
    var executable: URL = Self.gitURL
    func load() {
        run(executableURL: executable)
    }
}`;
		const otherFile = `struct B {
    func load() {
        let p = Process()
        p.executableURL = A.gitURL
    }
}`;
		const notAShim = `struct C {
    func load() {
        run(executableURL: URL(fileURLWithPath: "/usr/bin/env"))
    }
}`;
		const helper = `struct D {
    static let git = "/usr/bin/git"
    var executable = Self.git
    func load() async {
        _ = await HelperProcess.run(
            executable, ["status"])
        _ = await HelperProcess.run("/usr/bin/git", ["status"])
    }
}`;
		const scan = (
			files: Record<string, string>,
			allow: Record<string, string> = {},
		) =>
			unguardedShimStarts(files, shims, allow).map(
				(v) => `${v.site}:${v.line}`,
			);
		expect(scan({ "a.swift": unguarded })).toEqual(["a.swift#load:3"]);
		expect(scan({ "a.swift": guarded })).toEqual([]);
		expect(scan({ "a.swift": guardAfter })).toEqual(["a.swift#load:3"]);
		expect(scan({ "a.swift": viaConstant, "b.swift": otherFile })).toEqual([
			"a.swift#load:5",
			"b.swift#load:4",
		]);
		expect(scan({ "c.swift": notAShim })).toEqual([]);
		expect(scan({ "d.swift": helper })).toEqual([
			"d.swift#load:5",
			"d.swift#load:7",
		]);
		// A shim reached by name through env or a shell is a start too.
		const throughEnv = `struct D {
    func load() {
        run(executableURL: URL(fileURLWithPath: "/usr/bin/env"), arguments: ["git", "status"])
    }
}`;
		const assigned = `struct D {
    func load() {
        let p = Process()
        p.arguments = ["python3", "-c", "pass"]
    }
}`;
		const throughShell = `struct D {
    func load() {
        run(executableURL: URL(fileURLWithPath: "/bin/sh"), arguments: ["-c", "git status"])
    }
}`;
		const otherTool = `struct D {
    func load() {
        run(executableURL: URL(fileURLWithPath: "/usr/bin/env"), arguments: ["gh", "pr", "view"])
        tags(["merge", "git"])
    }
}`;
		expect(scan({ "d.swift": throughEnv })).toEqual(["d.swift#load:3"]);
		expect(scan({ "d.swift": assigned })).toEqual(["d.swift#load:4"]);
		expect(scan({ "d.swift": throughShell })).toEqual(["d.swift#load:3"]);
		expect(scan({ "d.swift": otherTool })).toEqual([]);
		expect(
			scan({ "a.swift": unguarded }, { "a.swift#load": "user asked" }),
		).toEqual([]);
	});
});
