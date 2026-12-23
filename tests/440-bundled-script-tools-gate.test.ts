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
// allowed lines, listed by exact text. tests/443 proves that
// `scripts/05-detect-failures.sh` runs the check over the built app.

setDefaultTimeout(60_000);

const ROOT = join(import.meta.dir, "..");
const LIB = join(ROOT, "scripts/lib/bundled-script-tools.sh");
const ALLOWLIST = join(ROOT, "scripts/lib/bundled-script-tools-allowlist.txt");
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

/** Each line starts a tool that YEN does not ship. */
const faults = [
	["lib/editor-handoff.sh", "    parsed=$(python3 - \"$x\" <<'PY'", "python3"],
	["bin/browse", '/usr/bin/python3 -c "print(1)"', "python3"],
	["commands/core/pane", "perl -e 1", "perl"],
	["commands/core/config", 'out=$(ruby -e "p 1")', "ruby"],
	[
		"yazi-config/yazi.toml",
		'trash = [{ run = "ya pub trash-empty --list %S", desc = "Empty" }]',
		"ya",
	],
	[
		"yazi-config/plugins/code-guard.yazi/main.lua",
		'    local child = Command("fd"):arg("x")',
		"fd",
	],
	[
		"yazi-config/keymap.toml",
		'    { on = "S", run = "search --via=rg", desc = "Search" },',
		"rg",
	],
	[
		"yazi-config/keymap.toml",
		'    { on = "s", run = "plugin search-guard  fd", desc = "Search names with your own fd" },',
		"fd",
	],
	["bin/yen-quicklook", "printf x | rg -n x", "rg"],
] as const;

describe("the bundled script tool check", () => {
	test("passes the scripts YEN bundles today, comments, Lua's ya API and names inside words", () => {
		const res = resources();
		appendFileSync(
			join(res, "bin/browse"),
			"\n# YEN ships no ya, fd or rg\nfdx=1; my_rg=2; ruby-lint=3\n",
		);
		appendFileSync(
			join(res, "yazi-config/plugins/code-guard.yazi/main.lua"),
			"\n-- calls ya pub\nya.notify({})\n",
		);
		const r = verify(res);
		expect(r).toEqual({
			status: 0,
			stderr: "",
			out: [
				expect.stringMatching(
					/^Verified bundled scripts: [2-9]\d+ files start no python3, perl, ruby, ya, fd or rg\.$/,
				),
			],
		});
	});

	test("names the file, line and tool of each fault, and an allowlist line that matches nothing", () => {
		const res = resources();
		const expected = faults.map(([rel, line, tool]) => {
			const before = readFileSync(join(res, rel), "utf8").split("\n").length;
			appendFileSync(join(res, rel), `\n${line}\n`);
			return `ERROR: ${rel}:${before + 1}: starts ${tool}: ${line.trim()}`;
		});
		const list = join(dir, "allow.txt");
		writeFileSync(
			list,
			`${readFileSync(ALLOWLIST, "utf8")}bin/browse|rg gone\n`,
		);
		const r = verify(res, list);
		expect(r.status).toBe(1);
		expect(r.out.sort()).toEqual(
			[
				...expected,
				"ERROR: allowlist line matches no bundled line: bin/browse|rg gone",
			].sort(),
		);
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

	test("fails closed on a missing folder, an empty bundle and an unreadable allowlist", () => {
		const res = resources();
		expect(verify(res, join(dir, "nope.txt"))).toMatchObject({
			status: 1,
			out: [`ERROR: allowlist is not readable: ${join(dir, "nope.txt")}`],
		});
		rmSync(join(res, "yazi-config"), { recursive: true });
		const missing = verify(res);
		expect(missing.status).toBe(1);
		expect(missing.out).toContain("ERROR: bundled folder missing: yazi-config");
		const empty = join(dir, "Empty/Resources");
		mkdirSync(join(empty, "bin"), { recursive: true });
		const none = verify(empty);
		expect(none.status).toBe(1);
		expect(none.out).toContain(`ERROR: no bundled script found under ${empty}`);
	});
});
