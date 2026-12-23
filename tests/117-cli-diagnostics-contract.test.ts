import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
	copyFileSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	readlinkSync,
	renameSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

setDefaultTimeout(30_000);

const repoRoot = join(import.meta.dir, "..");
const DIAGNOSE = "yen-terminal/customizations/diagnose-yen-cli.sh";
const LSREGISTER =
	"/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister";

const roots: string[] = [];
afterEach(() => {
	for (const root of roots.splice(0))
		rmSync(root, { force: true, recursive: true });
});

function program(path: string, body: string) {
	mkdirSync(dirname(path), { recursive: true });
	writeFileSync(path, `#!/bin/bash\n${body}\n`, { mode: 0o755 });
}

/** The real script in a copy of its folders, with a home and a local build of its own. */
function sandbox(config?: string) {
	const root = mkdtempSync(join(tmpdir(), "yen-cli-doctor-"));
	roots.push(root);
	const home = join(root, "home");
	const configDir = join(home, "Library/Application Support/com.yenchat.yen");
	const cli = join(
		root,
		"host-build/dd/Build/Products/ReleaseLocal/YEN.app/Contents/Resources/bin/yen",
	);
	const tools = join(root, "tools");
	program(cli, 'echo "yen 1.2.3"');
	// The Mac's own app database takes seconds to print.
	program(
		join(tools, "lsregister"),
		'for app in /Applications/YEN.app /x/yen.app /x/Other.app; do echo "path:   $app (0x1)"; done',
	);
	const source = readFileSync(join(repoRoot, DIAGNOSE), "utf8");
	expect(source).toContain(LSREGISTER);
	program(
		join(root, DIAGNOSE),
		source.replaceAll(LSREGISTER, join(tools, "lsregister")),
	);
	mkdirSync(join(root, "scripts/lib"), { recursive: true });
	for (const lib of ["yen-cli-resolve.sh", "host-app.sh"])
		copyFileSync(
			join(repoRoot, "scripts/lib", lib),
			join(root, "scripts/lib", lib),
		);
	mkdirSync(configDir, { recursive: true });
	writeFileSync(join(home, ".zshrc"), "");
	if (config !== undefined)
		writeFileSync(join(configDir, "config.yen"), config);
	return {
		cli,
		tools,
		zshrc: join(home, ".zshrc"),
		configFile: join(configDir, "config.yen"),
		configFiles: () => readdirSync(configDir).sort(),
		config: () => readFileSync(join(configDir, "config.yen"), "utf8"),
		run: (args: string[] = [], env: Record<string, string> = {}) => {
			const r = spawnSync("/bin/bash", [join(root, DIAGNOSE), ...args], {
				cwd: root,
				encoding: "utf8",
				env: {
					HOME: home,
					NODE_ENV: "test",
					PATH: "/usr/bin:/bin:/usr/sbin:/sbin",
					SHELL: "/bin/zsh",
					YEN_HOST_WORK: join(root, "host-build"),
					...env,
				},
			});
			return { out: `${r.stdout}${r.stderr}`, status: r.status };
		},
	};
}

describe("CLI diagnostics contract", () => {
	test("diagnose treats a missing manual wrapper as expected inside YEN-launched shells", () => {
		const { cli, run, zshrc } = sandbox();
		const { out, status } = run([], {
			PATH: `${dirname(cli)}:/usr/bin:/bin:/usr/sbin:/sbin`,
			TERM_PROGRAM: "yen",
			YEN_BIN_DIR: dirname(cli),
		});
		expect(status).toBe(0);
		expect(out).toContain(
			`No manual yen() wrapper in ${zshrc} (expected inside YEN-launched shells)`,
		);
		expect(out).toContain("Current CLI resolution looks healthy.");
		expect(out).not.toContain("init zsh");
		expect(out).toContain("Found 2 YEN.app entries in LaunchServices");
	});

	test("diagnose recommends the resolved local-build CLI path instead of a bare yen init command", () => {
		const { cli, run } = sandbox();
		const { out, status } = run();
		expect(status).toBe(0);
		expect(out).toContain(`CLI script found: ${cli}`);
		expect(out).toContain(`Run: "${cli}" init zsh`);
		expect(out).not.toContain("Run: yen init zsh");
	});

	test("fix removes invalid config entries and keeps remediation on the resolved CLI path", () => {
		const text = "font-size = 14\ncli: stale-wrapper\ntheme = yen";
		const { cli, config, configFiles, run } = sandbox(text);
		const { out, status } = run(["--fix"]);
		expect(status).toBe(0);
		expect(config()).toBe("font-size = 14\ntheme = yen");
		expect(configFiles()).toEqual([
			"config.yen",
			expect.stringMatching(/^config\.yen\.backup\.\d{8}-\d{6}$/),
		]);
		expect(out).toContain("Removed invalid 'cli:' entries from config.yen");
		expect(out).toContain(`Run: "${cli}" init zsh`);
	});

	test("fix edits the file behind a linked config.yen and keeps the link", () => {
		const { config, configFile, run } = sandbox(
			"cli: stale-wrapper\nbell = 1\n",
		);
		const kept = join(dirname(dirname(configFile)), "dotfiles.yen");
		renameSync(configFile, kept);
		symlinkSync(kept, configFile);
		expect(run(["--fix"]).status).toBe(0);
		expect(config()).toBe("bell = 1\n");
		expect(readlinkSync(configFile)).toBe(kept);
	});

	test("fix keeps a line whose bytes are not text", () => {
		const { configFile, run } = sandbox("");
		const line = Buffer.from([0x23, 0x20, 0xff, 0x0a]);
		writeFileSync(
			configFile,
			Buffer.concat([
				Buffer.from("font-size = 14\n"),
				line,
				Buffer.from("cli: stale-wrapper\ntheme = yen\n"),
			]),
		);
		expect(run(["--fix"], { LANG: "en_US.UTF-8" }).status).toBe(0);
		expect(readFileSync(configFile).toString("latin1")).toBe(
			"font-size = 14\n# \u00ff\ntheme = yen\n",
		);
	});

	test("without --fix an invalid config entry is named and nothing is written", () => {
		const text = "font-size = 14\ncli: stale-wrapper\n";
		const { config, configFiles, run } = sandbox(text);
		const named = run();
		expect(named.status).toBe(0);
		expect(named.out).toContain("2:cli: stale-wrapper");
		expect(named.out).toContain("--fix");
		const unknown = run(["--repair"]);
		expect(unknown.status).toBe(2);
		expect(unknown.out).toContain("Usage:");
		expect(config()).toBe(text);
		expect(configFiles()).toEqual(["config.yen"]);
	});

	test("fix changes nothing and says so when it cannot keep a backup", () => {
		const text = "font-size = 14\ncli: stale-wrapper\n";
		const { config, run, tools } = sandbox(text);
		// `cp` stands first on the PATH and fails, as on a full disk.
		program(join(tools, "cp"), "exit 1");
		const { out, status } = run(["--fix"], {
			PATH: `${tools}:/usr/bin:/bin:/usr/sbin:/sbin`,
		});
		expect(status).toBe(1);
		expect(config()).toBe(text);
		expect(out).not.toContain("Removed invalid");
		expect(out).not.toContain("Backup created");
		expect(out).toContain("Could not back up");
	});
});
