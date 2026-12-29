import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
	appendFileSync,
	chmodSync,
	cpSync,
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
import { sha256 } from "../scripts/lib/rebuild-data";
import { provideShare } from "../scripts/rebuild/lib/app-share";
import share from "../yen-app/share.json";
import {
	SHELL_ADDENDA as ADDENDA,
	ENGINE_SHELL_FIXTURE as FIXTURE,
	withShellLib,
} from "./fixtures/engine-shell";

setDefaultTimeout(60_000);

// YEN ships the terminal library's shell scripts from yen-app/share and one
// YEN addendum each for zsh and bash. The bundle phase installs the addenda,
// and the release check proves that the app holds each script byte for byte.
// tests/792 proves where the scripts come from.

const ROOT = join(import.meta.dir, "..");
const PHASE = join(
	ROOT,
	"scripts/lib/bundle-resource-phases/05-shell-integration.sh",
);
const FILES = [
	"bash/bash-preexec.sh",
	"bash/engine.bash",
	"zsh/.zshenv",
	"zsh/engine-integration",
];
/** Every shell the app integrates with, in the order of the names. */
const SHIPPED = [
	"bash/bash-preexec.sh",
	"bash/engine.bash",
	"elvish/lib/yen-integration.elv",
	"fish/vendor_conf.d/yen-shell-integration.fish",
	"nushell/vendor/autoload/yen.nu",
	"zsh/.zshenv",
	"zsh/engine-integration",
];
const LIBRARY = join(await provideShare(), "yen/shell-integration");

function fixture(run: (root: string) => void) {
	const root = realpathSync(mkdtempSync(join(tmpdir(), "yen-engine-shell-")));
	try {
		run(root);
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
}

describe("the shell files that the tests read", () => {
	test("are the files the app ships", () => {
		for (const file of FILES) {
			const bytes = readFileSync(join(FIXTURE, file));
			expect(
				share.files.find((f) => f.path === `yen/shell-integration/${file}`),
				file,
			).toEqual({
				path: `yen/shell-integration/${file}`,
				sha256: sha256(bytes),
				size: bytes.length,
			});
		}
	});

	test("carry the names the app sets", () => {
		const text = FILES.slice(1)
			.map((file) => readFileSync(join(FIXTURE, file), "utf8"))
			.join("\n");
		expect(text).not.toMatch(/ghostty|mitchellh/i);
		for (const name of [
			"YEN_ZSH_ZDOTDIR",
			"YEN_BASH_INJECT",
			"YEN_SHELL_FEATURES",
			"_yen_precmd()",
			"__yen_precmd()",
			'"$YEN_BIN_DIR/yen" +ssh',
			"/yen-integration",
		])
			expect(text).toContain(name);
	});
});

describe("the shell bundle phase", () => {
	const runPhase = (root: string, custom: string) =>
		spawnSync(
			"/bin/bash",
			[
				"-c",
				'set -e; PROJECT_ROOT="$1"; YEN_CLI_DIR="$2/yen-cli"; APP_PATH="$1/YEN.app"; CUSTOMIZATIONS_DIR="$4"; VERSION_JSON="$1/version.json"; cd "$1"; source "$3"; echo shell-phase-complete',
				"phase",
				root,
				ROOT,
				PHASE,
				custom,
			],
			{
				cwd: root,
				encoding: "utf8",
				env: {
					HOME: root,
					NODE_ENV: "test",
					PATH: "/usr/bin:/bin",
					TMPDIR: `${root}/`,
				},
			},
		);
	const bundleDir = (root: string) =>
		join(root, "YEN.app/Contents/Resources/yen/shell-integration");
	const prepare = (root: string) => {
		writeFileSync(join(root, "version.json"), '{"version":"2.000"}\n');
		mkdirSync(join(root, "scripts/lib"), { recursive: true });
		for (const lib of ["json-utils.py", "shell-integration-files.sh"])
			cpSync(join(ROOT, "scripts/lib", lib), join(root, "scripts/lib", lib));
		// The app build copies yen-app/share/yen as it is.
		cpSync(LIBRARY, bundleDir(root), { recursive: true });
	};

	test("adds the addenda and leaves the library's files as they are", () =>
		fixture((root) => {
			prepare(root);
			const r = runPhase(root, join(ROOT, "yen-terminal/customizations"));
			expect(r.status, r.stdout + r.stderr).toBe(0);
			expect(r.stdout).toContain("shell-phase-complete");
			const out = bundleDir(root);
			for (const [from, to] of [
				["zsh/yen-integration.zsh", "zsh/yen-integration"],
				["bash/yen-integration.bash", "bash/yen.bash"],
			] as const) {
				expect(readFileSync(join(out, to))).toEqual(
					readFileSync(join(ADDENDA, from)),
				);
				expect(statSync(join(out, to)).mode & 0o111).toBe(0o111);
			}
			expect(
				withShellLib('shell_integration_issues "$1" "$2"', [LIBRARY, out])
					.stdout,
			).toBe("Verified 7 shell files\n");
		}));

	test("fails without an addendum", () =>
		fixture((root) => {
			prepare(root);
			const custom = join(root, "custom");
			cpSync(ADDENDA, join(custom, "shell-integration"), { recursive: true });
			rmSync(join(custom, "shell-integration/bash/yen-integration.bash"));
			const r = runPhase(root, custom);
			expect(r.status).not.toBe(0);
			expect(r.stdout).not.toContain("shell-phase-complete");
			expect(r.stdout).toContain("ERROR: YEN shell addendum missing");
		}));
});

// tests/443 proves that the release gate runs it on the built app.
describe("the release check of the bundled shell integration", () => {
	const install = (root: string) => {
		const out = join(root, "bundle");
		cpSync(LIBRARY, out, { recursive: true });
		const r = withShellLib('install_shell_addenda "$1" "$2"', [ADDENDA, out]);
		expect(r.status, r.stdout).toBe(0);
		return out;
	};
	const issues = (from: string, out: string) =>
		withShellLib('shell_integration_issues "$1" "$2"', [from, out]);

	test("passes an installed bundle", () =>
		fixture((root) => {
			const r = issues(LIBRARY, install(root));
			expect(r.status, r.stdout).toBe(0);
			expect(r.stdout).toBe("Verified 7 shell files\n");
		}));

	test("names each fault of a bundle, and nothing else", () =>
		fixture((root) => {
			const out = install(root);
			for (const file of FILES.slice(0, 3))
				appendFileSync(join(out, file), "\n");
			rmSync(join(out, "zsh/engine-integration"));
			rmSync(join(out, "bash/yen.bash"));
			writeFileSync(join(out, "zsh/yen-integration"), "function y() { :; }\n");
			chmodSync(join(out, "zsh/yen-integration"), 0o644);
			writeFileSync(join(out, "fish/old.fish"), "");
			const r = issues(LIBRARY, out);
			expect(r.status).toBe(1);
			expect(r.stdout.trimEnd().split("\n").sort()).toEqual(
				[
					"shell integration bash/bash-preexec.sh differs from its source",
					"shell integration bash/engine.bash differs from its source",
					"shell integration zsh/.zshenv differs from its source",
					"shell integration file missing from the bundle: zsh/engine-integration",
					"YEN shell addendum missing: bash/yen.bash",
					"YEN shell addendum not executable: zsh/yen-integration",
					"YEN shell addendum defines no browse: zsh/yen-integration",
					"zsh addendum does not load engine-integration",
					"unexpected shell integration file bundled: fish/old.fish",
				].sort(),
			);
		}));

	test("fails when the source folder is missing or empty", () =>
		fixture((root) => {
			const out = install(root);
			const absent = issues(join(root, "absent"), out);
			expect(absent.status).toBe(1);
			expect(absent.stdout).toContain("shell integration folder missing");
			mkdirSync(join(root, "empty"));
			const empty = issues(join(root, "empty"), out);
			expect(empty.status).toBe(1);
			expect(empty.stdout.trimEnd().split("\n").sort()).toEqual(
				SHIPPED.map(
					(file) => `shell integration file missing from its source: ${file}`,
				),
			);
		}));

	test("fails on a shell file that neither the source nor the bundle has", () => {
		for (const file of SHIPPED)
			fixture((root) => {
				const source = join(root, "source");
				cpSync(LIBRARY, source, { recursive: true });
				const out = install(root);
				rmSync(join(source, file));
				rmSync(join(out, file));
				const r = issues(source, out);
				expect(r.status).toBe(1);
				expect(r.stdout).toContain(
					`shell integration file missing from its source: ${file}\n`,
				);
			});
	});
});
