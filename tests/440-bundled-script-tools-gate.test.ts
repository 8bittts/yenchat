import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
	appendFileSync,
	chmodSync,
	copyFileSync,
	cpSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	realpathSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Release gate: no script YEN bundles under Contents/Resources (`bin`, the CLI's
// `lib` and `commands`, and `yazi-config`) may start python3, perl or ruby,
// which a Mac without the developer tools lacks, or ya, fd or rg, which YEN no
// longer bundles. The 2 optional search keys of the file browser are the only
// allowed lines, listed by exact text. `scripts/05-detect-failures.sh` runs the
// check over the built app.

setDefaultTimeout(60_000);

const ROOT = join(import.meta.dir, "..");
const LIB = join(ROOT, "scripts/lib/bundled-script-tools.sh");
const ALLOWLIST = join(ROOT, "scripts/lib/bundled-script-tools-allowlist.txt");
const DETECT = join(ROOT, "scripts/05-detect-failures.sh");
const CUSTOM = join(ROOT, "yen-terminal/customizations");

let dir = "";
afterEach(() => {
	if (dir) rmSync(dir, { recursive: true, force: true });
	dir = "";
});

/** The app's Resources folder, built from the tracked sources the bundle phases copy. */
function resources(): string {
	dir = realpathSync(mkdtempSync(join(tmpdir(), "yen-script-tools-")));
	const r = join(dir, "YEN.app/Contents/Resources");
	mkdirSync(join(r, "bin"), { recursive: true });
	copyFileSync(join(ROOT, "yen-cli/bin/yen"), join(r, "bin/yen"));
	for (const name of [
		"browse",
		"yen-quicklook",
		"yen-yazi-edit",
		"yen-yazi-extract",
	])
		copyFileSync(join(CUSTOM, "bin", name), join(r, "bin", name));
	copyFileSync("/bin/ls", join(r, "bin/yazi"));
	chmodSync(join(r, "bin/yazi"), 0o755);
	cpSync(join(ROOT, "yen-cli/lib"), join(r, "lib"), { recursive: true });
	cpSync(join(ROOT, "yen-cli/commands"), join(r, "commands"), {
		recursive: true,
	});
	cpSync(join(CUSTOM, "yazi-config"), join(r, "yazi-config"), {
		recursive: true,
	});
	return r;
}

function verify(res: string, allowlist = ALLOWLIST) {
	const r = spawnSync(
		"/bin/bash",
		[
			"-c",
			'source "$1"; verify_bundled_script_tools "$2" "$3"',
			"_",
			LIB,
			res,
			allowlist,
		],
		{
			encoding: "utf8",
			env: {
				PATH: "/usr/bin:/bin:/usr/sbin:/sbin",
				DEVELOPER_DIR: "/var/empty/yen-no-developer-tools",
				NODE_ENV: "test",
			},
		},
	);
	return {
		status: r.status,
		out: r.stdout.trimEnd().split("\n"),
		stderr: r.stderr,
	};
}

describe("the bundled script tool check", () => {
	test("passes the scripts YEN bundles today and counts what it read", () => {
		const r = verify(resources());
		expect(r.stderr).toBe("");
		expect(r.status).toBe(0);
		expect(r.out).toHaveLength(1);
		const m =
			/^Verified bundled scripts: (\d+) files start no python3, perl, ruby, ya, fd or rg\.$/.exec(
				r.out[0] ?? "",
			);
		expect(m).not.toBeNull();
		expect(Number(m?.[1])).toBeGreaterThanOrEqual(20);
	});

	const cases: [string, string, string, string][] = [
		[
			"a python3 here-document in a sourced lib",
			"lib/editor-handoff.sh",
			"    parsed=$(python3 - \"$x\" <<'PY'",
			"python3",
		],
		[
			"an absolute python3 path in a bin script",
			"bin/browse",
			'/usr/bin/python3 -c "print(1)"',
			"python3",
		],
		["perl in a CLI command", "commands/core/help", "perl -e 1", "perl"],
		[
			"ruby in a CLI command",
			"commands/core/config",
			'out=$(ruby -e "p 1")',
			"ruby",
		],
		[
			"a ya opener",
			"yazi-config/yazi.toml",
			'trash = [{ run = "ya pub trash-empty --list %S", desc = "Empty" }]',
			"ya",
		],
		[
			"fd from a Lua plugin",
			"yazi-config/plugins/code-guard.yazi/main.lua",
			'    local child = Command("fd"):arg("x")',
			"fd",
		],
		[
			"an unlisted rg key",
			"yazi-config/keymap.toml",
			'    { on = "S", run = "search --via=rg", desc = "Search" },',
			"rg",
		],
		["rg in a pipe", "bin/yen-quicklook", "printf x | rg -n x", "rg"],
	];
	for (const [what, rel, line, tool] of cases) {
		test(`fails on ${what}, naming the file, line and tool`, () => {
			const res = resources();
			const before = readFileSync(join(res, rel), "utf8").split("\n").length;
			appendFileSync(join(res, rel), `\n${line}\n`);
			const r = verify(res);
			expect(r.status).toBe(1);
			expect(r.out).toContain(
				`ERROR: ${rel}:${before + 1}: starts ${tool}: ${line.trim()}`,
			);
		});
	}

	test("ignores comments, the Lua ya API, names inside words and binaries", () => {
		const res = resources();
		appendFileSync(
			join(res, "bin/browse"),
			"\n# YEN ships no ya, fd or rg\nfdx=1; my_rg=2; ruby-lint=3\n",
		);
		appendFileSync(
			join(res, "yazi-config/plugins/code-guard.yazi/main.lua"),
			"\n-- calls ya pub\nya.notify({})\n",
		);
		expect(verify(res).status).toBe(0);
	});

	test("an allowed line must match exactly", () => {
		const res = resources();
		const keymap = join(res, "yazi-config/keymap.toml");
		writeFileSync(
			keymap,
			readFileSync(keymap, "utf8").replace(
				"plugin search-guard fd",
				"plugin search-guard  fd",
			),
		);
		const r = verify(res);
		expect(r.status).toBe(1);
		expect(
			r.out.some(
				(l) =>
					l.startsWith("ERROR: yazi-config/keymap.toml:") &&
					l.includes(": starts fd: "),
			),
		).toBe(true);
	});

	test("the allowlist holds exactly the 2 search keys", () => {
		const entries = readFileSync(ALLOWLIST, "utf8")
			.split("\n")
			.filter((l) => l !== "" && !l.startsWith("#"));
		expect(entries).toEqual([
			'yazi-config/keymap.toml|    { on = "s", run = "plugin search-guard fd", desc = "Search names with your own fd" },',
			'yazi-config/keymap.toml|    { on = "S", run = "plugin search-guard rg", desc = "Search contents with your own rg" },',
		]);
	});

	test("an allowlist line that matches nothing fails", () => {
		const res = resources();
		const list = join(dir, "allow.txt");
		writeFileSync(
			list,
			`${readFileSync(ALLOWLIST, "utf8")}bin/browse|rg gone\n`,
		);
		const r = verify(res, list);
		expect(r.status).toBe(1);
		expect(r.out).toContain(
			"ERROR: allowlist line matches no bundled line: bin/browse|rg gone",
		);
	});

	test("fails closed on a missing folder, an empty bundle and an unreadable allowlist", () => {
		const res = resources();
		rmSync(join(res, "yazi-config"), { recursive: true });
		expect(verify(res).out).toContain(
			"ERROR: bundled folder missing: yazi-config",
		);
		const empty = join(dir, "Empty/Resources");
		mkdirSync(join(empty, "bin"), { recursive: true });
		mkdirSync(join(empty, "yazi-config"));
		const r = verify(empty);
		expect(r.status).toBe(1);
		expect(r.out).toContain(`ERROR: no bundled script found under ${empty}`);
		expect(verify(resources(), join(dir, "nope.txt")).out).toEqual([
			`ERROR: allowlist is not readable: ${join(dir, "nope.txt")}`,
		]);
	});
});

describe("05-detect-failures runs it", () => {
	test("sources the library, fails on each error and keeps a receipt", () => {
		const detect = readFileSync(DETECT, "utf8");
		expect(detect).toContain(
			'source "$REPO_ROOT/scripts/lib/bundled-script-tools.sh"',
		);
		expect(detect).toMatch(
			/if ! SCRIPT_TOOLS_OUT=\$\(verify_bundled_script_tools "\$RESOURCES" 2>&1\); then\n\s+fail "Bundled script tool check failed"/,
		);
		expect(detect).toContain(
			'ERROR:*) fail "Bundled script: ${script_tools_line#ERROR: }" ;;',
		);
		expect(detect).toContain(
			'[ -n "$SCRIPT_TOOLS_RECEIPT" ] || fail "Bundled script tool check passed but printed no count"',
		);
		expect(detect).toMatch(
			/^gate_unit_ran build-artifacts ".*\$\{SCRIPT_TOOLS_RECEIPT:-script_tools=unchecked\}.*"$/m,
		);
	});
});
