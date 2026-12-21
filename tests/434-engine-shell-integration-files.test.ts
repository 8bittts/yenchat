import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
	appendFileSync,
	chmodSync,
	cpSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	realpathSync,
	rmSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	SHELL_ADDENDA as ADDENDA,
	ENGINE_SHELL_FIXTURE as ENGINE_FIXTURE,
	SHELL_FILES_LIB as LIB,
	withShellLib,
} from "./fixtures/engine-shell";

// YEN ships the engine's zsh and bash integration unchanged except for the
// brand, and one YEN addendum per shell. The engine build emits these scripts
// unbranded (the overlay branding pass picks files by extension and they have
// none it rewrites), so the bundle phase brands them with the same expressions
// that pass uses, and the release check proves each bundled engine file equals
// the engine build's file for this brand, byte for byte.

const ROOT = join(import.meta.dir, "..");
const PHASE = join(
	ROOT,
	"scripts/lib/bundle-resource-phases/05-shell-integration.sh",
);
const ENGINE_FILES = [
	"zsh/.zshenv",
	"zsh/ghostty-integration",
	"bash/ghostty.bash",
	"bash/bash-preexec.sh",
];

const sha256 = (path: string) =>
	createHash("sha256").update(readFileSync(path)).digest("hex");

function bash(script: string, args: string[] = [], cwd = ROOT) {
	return spawnSync("/bin/bash", ["-c", script, "t", ...args], {
		cwd,
		encoding: "utf8",
		env: {
			HOME: tmpdir(),
			NODE_ENV: "test",
			PATH: "/usr/bin:/bin",
			TMPDIR: `${tmpdir()}/`,
		},
	});
}

function fixture(run: (root: string) => void) {
	const root = realpathSync(mkdtempSync(join(tmpdir(), "yen-engine-shell-")));
	try {
		run(root);
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
}

/** An engine build output with the pinned engine files. */
function engineShare(root: string): string {
	const share = join(root, "yen-terminal/ghostty/zig-out/share/yen");
	cpSync(ENGINE_FIXTURE, join(share, "shell-integration"), {
		recursive: true,
	});
	return join(share, "shell-integration");
}

describe("the pinned engine shell files", () => {
	test("are the files the engine build declares", () => {
		const declared = JSON.parse(
			readFileSync(join(ROOT, "yen-app/engine-share.json"), "utf8"),
		) as { files: { path: string; sha256: string; size: number }[] };
		for (const file of ENGINE_FILES) {
			const entry = declared.files.find(
				(f) => f.path === `yen/shell-integration/${file}`,
			);
			expect(entry, file).toBeDefined();
			const path = join(ENGINE_FIXTURE, file);
			expect({ file, sha256: sha256(path), size: statSync(path).size }).toEqual(
				{ file, sha256: entry?.sha256 ?? "", size: entry?.size ?? -1 },
			);
		}
	});

	test("are branded with exactly the overlay branding pass's expressions", () => {
		const phase = readFileSync(
			join(ROOT, "scripts/lib/overlay-phases/01-branding.sh"),
			"utf8",
		);
		const pass = phase.slice(
			phase.indexOf('rewrite_files_containing "Branding"'),
		);
		const expressions = (text: string) =>
			[...text.slice(0, text.search(/\n\s*\n/)).matchAll(/-e '([^']+)'/g)].map(
				(m) => m[1],
			);
		const lib = readFileSync(LIB, "utf8");
		const brand = lib.slice(lib.indexOf("ENGINE_SHELL_BRAND=("));
		expect(expressions(pass).length).toBe(5);
		expect(expressions(brand)).toEqual(expressions(pass));
	});

	test("carry the names the branded engine sets once branded", () => {
		const r = withShellLib(
			'for f in zsh/.zshenv zsh/ghostty-integration bash/ghostty.bash; do engine_shell_branded "$1/$f"; done',
			[ENGINE_FIXTURE],
		);
		expect(r.status, r.stderr).toBe(0);
		expect(r.stdout).not.toMatch(/ghostty|mitchellh/i);
		for (const name of [
			"YEN_ZSH_ZDOTDIR",
			"YEN_BASH_INJECT",
			"YEN_SHELL_FEATURES",
			"_yen_precmd()",
			"__yen_precmd()",
			'"$YEN_BIN_DIR/yen" +ssh',
			"/yen-integration",
		])
			expect(r.stdout).toContain(name);
	});
});

describe("the shell bundle phase", () => {
	const runPhase = (root: string) =>
		bash(
			'set -e; PROJECT_ROOT="$1"; YEN_TERMINAL_DIR="$1/yen-terminal"; YEN_CLI_DIR="$2/yen-cli"; APP_PATH="$1/YEN.app"; CUSTOMIZATIONS_DIR="$2/yen-terminal/customizations"; VERSION_JSON="$1/version.json"; cd "$1"; source "$3"; echo shell-phase-complete',
			[root, ROOT, PHASE],
			root,
		);
	const bundleDir = (root: string) =>
		join(root, "YEN.app/Contents/Resources/yen/shell-integration");
	const prepare = (root: string) => {
		const engine = engineShare(root);
		writeFileSync(join(root, "version.json"), '{"version":"2.000"}\n');
		mkdirSync(join(root, "scripts/lib"), { recursive: true });
		for (const lib of ["json-utils.py", "shell-integration-files.sh"])
			cpSync(join(ROOT, "scripts/lib", lib), join(root, "scripts/lib", lib));
		// The app build copies the engine's share folder as it is.
		cpSync(engine, bundleDir(root), { recursive: true });
		return engine;
	};

	test("ships the engine files for this brand and the addenda, and no upstream name", () =>
		fixture((root) => {
			const engine = prepare(root);
			const r = runPhase(root);
			expect(r.status, r.stdout + r.stderr).toBe(0);
			expect(r.stdout).toContain("shell-phase-complete");
			const out = bundleDir(root);
			const branded = (file: string) =>
				withShellLib('engine_shell_branded "$1"', [join(engine, file)]).stdout;
			expect(readFileSync(join(out, "zsh/.zshenv"), "utf8")).toBe(
				branded("zsh/.zshenv"),
			);
			expect(readFileSync(join(out, "zsh/engine-integration"), "utf8")).toBe(
				branded("zsh/ghostty-integration"),
			);
			expect(readFileSync(join(out, "bash/engine.bash"), "utf8")).toBe(
				branded("bash/ghostty.bash"),
			);
			expect(readFileSync(join(out, "bash/bash-preexec.sh"))).toEqual(
				readFileSync(join(engine, "bash/bash-preexec.sh")),
			);
			expect(readFileSync(join(out, "zsh/yen-integration"))).toEqual(
				readFileSync(join(ADDENDA, "zsh/yen-integration.zsh")),
			);
			expect(readFileSync(join(out, "bash/yen.bash"))).toEqual(
				readFileSync(join(ADDENDA, "bash/yen-integration.bash")),
			);
			for (const file of ["zsh/yen-integration", "bash/yen.bash"])
				expect(statSync(join(out, file)).mode & 0o111).toBe(0o111);
			for (const file of ["zsh/ghostty-integration", "bash/ghostty.bash"])
				expect(existsSync(join(out, file))).toBe(false);
			expect(
				withShellLib('shell_integration_issues "$1" "$2"', [engine, out])
					.status,
			).toBe(0);
		}));

	test("fails when the engine build lacks one of its shell files", () =>
		fixture((root) => {
			const engine = prepare(root);
			rmSync(join(engine, "bash/ghostty.bash"));
			const r = runPhase(root);
			expect(r.status).not.toBe(0);
			expect(r.stdout).not.toContain("shell-phase-complete");
			expect(r.stdout + r.stderr).toContain(
				"engine shell integration file missing",
			);
		}));
});

describe("the release check of the bundled shell integration", () => {
	const install = (root: string) => {
		const engine = engineShare(root);
		const out = join(root, "bundle");
		const r = withShellLib('install_shell_integration "$1" "$2" "$3"', [
			engine,
			ADDENDA,
			out,
		]);
		expect(r.status, r.stdout + r.stderr).toBe(0);
		return { engine, out };
	};
	const issues = (engine: string, out: string) =>
		withShellLib('shell_integration_issues "$1" "$2"', [engine, out]);

	test("passes an installed bundle", () =>
		fixture((root) => {
			const { engine, out } = install(root);
			const r = issues(engine, out);
			expect(r.status, r.stdout).toBe(0);
			expect(r.stdout).toBe("Verified 4 engine shell files\n");
		}));

	for (const [what, change, message] of [
		[
			"a changed engine byte",
			(out: string) => appendFileSync(join(out, "bash/engine.bash"), "\n"),
			"shell integration bash/engine.bash differs from the engine's bash/ghostty.bash",
		],
		[
			"an unbranded engine file",
			(out: string) =>
				cpSync(join(ENGINE_FIXTURE, "zsh/.zshenv"), join(out, "zsh/.zshenv")),
			"shell integration zsh/.zshenv differs from the engine's zsh/.zshenv",
		],
		[
			"a missing engine file",
			(out: string) => rmSync(join(out, "zsh/engine-integration")),
			"shell integration file missing from the bundle: zsh/engine-integration",
		],
		[
			"an upstream-named file",
			(out: string) =>
				writeFileSync(join(out, "zsh/ghostty-integration"), "# stale\n"),
			"upstream-named shell integration file still bundled: zsh/ghostty-integration",
		],
		[
			"a missing addendum",
			(out: string) => rmSync(join(out, "bash/yen.bash")),
			"YEN shell addendum missing: bash/yen.bash",
		],
		[
			"an addendum that is not executable",
			(out: string) => chmodSync(join(out, "zsh/yen-integration"), 0o644),
			"YEN shell addendum not executable: zsh/yen-integration",
		],
		[
			"an addendum that does not load the engine",
			(out: string) =>
				writeFileSync(
					join(out, "zsh/yen-integration"),
					"function y() { :; }\nfunction browse() { :; }\n",
				),
			"zsh addendum does not load engine-integration",
		],
	] as const)
		test(`fails on ${what}`, () =>
			fixture((root) => {
				const { engine, out } = install(root);
				change(out);
				const r = issues(engine, out);
				expect(r.status).toBe(1);
				expect(r.stdout).toContain(message);
			}));

	test("fails when the engine build output is missing", () =>
		fixture((root) => {
			const { out } = install(root);
			const r = issues(join(root, "absent"), out);
			expect(r.status).toBe(1);
			expect(r.stdout).toContain("engine shell integration output missing");
		}));

	test("runs in the release gate against the engine build output", () => {
		const gate = readFileSync(
			join(ROOT, "scripts/05-detect-failures.sh"),
			"utf8",
		);
		expect(gate).toContain(
			'source "$REPO_ROOT/scripts/lib/shell-integration-files.sh"',
		);
		expect(gate).toMatch(
			/shell_integration_issues "\$REPO_ROOT\/yen-terminal\/ghostty\/zig-out\/share\/yen\/shell-integration" "\$RESOURCES\/yen\/shell-integration"/,
		);
		expect(gate).not.toContain("_yen_run_app_command");
	});
});
