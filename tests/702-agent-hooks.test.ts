import { describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const repoRoot = join(import.meta.dir, "..");
const hooks = join(repoRoot, ".claude/hooks");

/** What Claude Code does with a hook: JSON on stdin, an answer on stdout. */
function run(hook: string, input: object, env: Record<string, string> = {}) {
	const result = Bun.spawnSync(["/bin/bash", join(hooks, hook)], {
		stdin: Buffer.from(JSON.stringify(input)),
		env: { PATH: process.env.PATH ?? "", HOME: tmpdir(), ...env },
	});
	expect(result.exitCode, result.stderr.toString()).toBe(0);
	return result.stdout.toString();
}

function denied(hook: string, toolInput: object) {
	const out = run(hook, { tool_input: toolInput });
	if (out === "") return false;
	const { hookSpecificOutput } = JSON.parse(out);
	expect(hookSpecificOutput.hookEventName).toBe("PreToolUse");
	expect(hookSpecificOutput.permissionDecision).toBe("deny");
	return true;
}

const verdicts = (hook: string, commands: string[]) =>
	commands.map((command) => `${denied(hook, { command })} ${command}`);
const all = (verdict: boolean, commands: string[]) =>
	commands.map((command) => `${verdict} ${command}`);

describe("the guard against a recursive forced removal", () => {
	test("denies it in every spelling", () => {
		const commands = [
			"rm -rf Sources",
			"rm -fr Sources",
			"rm -Rf Sources",
			"rm -r -f Sources",
			"rm -f -r Sources",
			"rm -rvf Sources",
			"rm --recursive --force Sources",
			"rm -r --force Sources",
			"rm -r Sources -f",
			"/bin/rm -rf Sources",
			"command rm -rf Sources",
			"cd app && rm -rf Sources",
			"echo ok\nrm -rf Sources",
			"rm \\\n  -rf Sources",
			'sh -c "rm -rf Sources"',
			"find . -name x | xargs rm -rf",
		];
		expect(verdicts("block-rm.sh", commands)).toEqual(all(true, commands));
	});

	test("denies it when only another part of the line names a cache", () => {
		const commands = [
			"rm -rf Sources; ls /tmp/",
			"rm -rf Sources /tmp/scratch",
			"rm -rf Sources > /tmp/log",
			"rm -rf /tmp/../Users/dev/Sources",
			"rm -rf .next && rm -rf Sources",
			"rm -rf zig-cache-notes",
			"rm -rf /tmp",
		];
		expect(verdicts("block-rm.sh", commands)).toEqual(all(true, commands));
	});

	test("allows a build cache or a temporary folder", () => {
		const commands = [
			"rm -rf .next",
			"rm -fr .next node_modules/.cache",
			"rm -rf /tmp/scratch",
			"rm -rf /private/tmp/scratch /private/var/tmp/run",
			"rm -rf /var/folders/ab/cd/T/run 2>/dev/null",
			'rm -rf "yen-terminal/ghostty/zig-out" && echo done',
			"rm -rf ~/Library/Developer/Xcode/DerivedData/YEN-abc",
			"rm -rf .yen-zig-global-cache || true",
		];
		expect(verdicts("block-rm.sh", commands)).toEqual(all(false, commands));
	});

	test("allows a removal that is not both recursive and forced", () => {
		const commands = [
			"rm -f notes.txt",
			"rm -r empty",
			"docker run --rm -f image",
			"trash Sources",
			"echo form -rf",
		];
		expect(verdicts("block-rm.sh", commands)).toEqual(all(false, commands));
	});

	test("judges a path in a variable by the value the same command gave it", () => {
		const allowed = [
			'S=/private/tmp/scratch; rm -rf "$S/run"',
			"S=/private/tmp/scratch && cd app && command rm -rf $S/a ${S}/b",
			"T=$(mktemp -d)\nrm -rf $T",
			'S=/tmp/scratch; R="$S/run"; rm -rf "$R"',
			"rm -rf $TMPDIR/run",
		];
		const refused = [
			"rm -rf $S/run",
			"S=/Users/dev/app; rm -rf $S/Sources",
			"S=/tmp/scratch; S=/Users/dev/app; rm -rf $S/Sources",
			"S=/tmp/scratch rm -rf $S/run",
			"S=/tmp; rm -rf $S/",
			"S=/tmp/scratch; rm -rf $S/../../Users/dev",
			"for d in a b; do rm -rf $d; done",
			"S=/tmp/scratch; rm -rf $S/run $OTHER",
		];
		expect(verdicts("block-rm.sh", allowed)).toEqual(all(false, allowed));
		expect(verdicts("block-rm.sh", refused)).toEqual(all(true, refused));
	});

	test("ignores text that no shell runs, and reads text that one does", () => {
		const text = [
			"grep -n 'rm -rf Sources' notes.md",
			'git commit -m "Stop using rm -rf Sources"',
			"cat > notes.md <<'E'\nrm -rf Sources\nE",
			"cat > run.sh <<'E'\ndon't\nrm -rf Sources\nE\necho done",
			"python3 - <<'E'\nprint('rm -rf Sources')\nE",
			"ls # not rm -rf Sources",
		];
		const run = [
			"bash -c 'rm -rf Sources'",
			"zsh -lc 'cd app; rm -rf Sources'",
			"eval 'rm -rf Sources'",
			"ssh host 'rm -rf Sources'",
			"bash <<'E'\nrm -rf Sources\nE",
			"ssh host bash -s <<'E'\nrm -rf Sources\nE",
			'echo "$(rm -rf Sources)"',
			"cat <<E\n$(rm -rf Sources)\nE",
			"cat > notes.md <<'E'\ntext\nE\nrm -rf Sources",
			"rm -rf 'My Sources'",
			"rm -rf /tmp/scratch 'My Sources'",
			"echo don\\'t; rm -rf Sources; echo it\\'s",
			"echo 'unfinished; rm -rf Sources",
		];
		expect(verdicts("block-rm.sh", text)).toEqual(all(false, text));
		expect(verdicts("block-rm.sh", run)).toEqual(all(true, run));
	});
});

describe("the guard against deep signing", () => {
	test("denies it wherever the flag stands", () => {
		const commands = [
			"codesign --deep --sign - YEN.app",
			"codesign --force --deep --sign - YEN.app",
			"codesign -f -s - --deep YEN.app",
			"codesign -fs - -v --deep YEN.app",
			"/usr/bin/codesign --force \\\n  --deep YEN.app",
			"codesign --deep YEN.app",
			"codesign --verify YEN.app && codesign -s - --deep YEN.app",
		];
		expect(verdicts("guard-codesign-deep.sh", commands)).toEqual(
			all(true, commands),
		);
	});

	test("allows a deep verification and signing without the flag", () => {
		const commands = [
			"codesign --verify --deep --strict YEN.app",
			"codesign --verify --deep --strict --verbose=2 YEN.app",
			"codesign -v --deep YEN.app",
			"codesign -dvvv --deep YEN.app",
			"codesign --force --sign - YEN.app",
			"codesign --sign - YEN.app; ls --deep",
		];
		expect(verdicts("guard-codesign-deep.sh", commands)).toEqual(
			all(false, commands),
		);
	});
});

describe("the guard for the engine's name in release text", () => {
	const text = "Faster scrolling from the new Ghostty engine.";
	const releaseCopy = join(repoRoot, "lib/release-notes/release-notes-copy.ts");
	const versionRecord = join(repoRoot, "public/stable/version.json");

	test("denies the name in an edit and in a new file", () => {
		for (const file_path of [
			releaseCopy,
			versionRecord,
			join(repoRoot, "public/stable/appcast.xml"),
		])
			for (const input of [
				{ file_path, old_string: "a", new_string: text },
				{ file_path, content: text },
				{ file_path, content: "The file list uses yazi." },
			])
				expect(denied("guard-upstream-names.sh", input), file_path).toBe(true);
	});

	test("guards files that exist", () => {
		expect(existsSync(releaseCopy)).toBe(true);
		expect(existsSync(versionRecord)).toBe(true);
	});

	test("allows an edit that takes the name out", () => {
		expect(
			denied("guard-upstream-names.sh", {
				file_path: releaseCopy,
				old_string: text,
				new_string: "Faster scrolling from the new terminal engine.",
			}),
		).toBe(false);
	});

	test("allows the name on the pages that credit the project", () => {
		for (const file of [
			"app/home-client.tsx",
			"app/terms/terms-client.tsx",
			"public/llms.txt",
		]) {
			const file_path = join(repoRoot, file);
			expect(readFileSync(file_path, "utf8"), file).toContain("Ghostty");
			expect(
				denied("guard-upstream-names.sh", { file_path, new_string: text }),
				file,
			).toBe(false);
		}
	});
});

describe("the command notification", () => {
	/** The title and body the hook gives to `osascript`, or "" when it posts nothing. */
	function posted(input: object) {
		const home = mkdtempSync(join(tmpdir(), "yen-hook-"));
		const log = join(home, "posted");
		writeFileSync(
			join(home, "osascript"),
			`#!/bin/bash\nprintf %s "$YEN_BUILD_PAYLOAD" > "${log}"\n`,
			{ mode: 0o755 },
		);
		run("notify-complete.sh", input, {
			PATH: `${home}:${process.env.PATH ?? ""}`,
			HOME: home,
		});
		return existsSync(log) ? readFileSync(log, "utf8") : "";
	}

	test("names a finished command and its time", () => {
		expect(
			posted({
				hook_event_name: "PostToolUse",
				tool_input: { command: "bun run build" },
				tool_response: { stdout: "", stderr: "", interrupted: false },
				duration_ms: 42_000,
			}),
		).toBe("YEN Build completed\nCommand: bun run build | 42s");
	});

	test("says that a command failed, with its exit code", () => {
		expect(
			posted({
				hook_event_name: "PostToolUseFailure",
				tool_input: { command: "bun run test" },
				error: "Exit code 7\n3 tests failed",
				is_interrupt: false,
				duration_ms: 4187,
			}),
		).toBe("YEN Test Run failed (exit 7)\nCommand: bun run test | 4s");
	});

	test("says failed when the failure gives no exit code", () => {
		expect(
			posted({
				hook_event_name: "PostToolUseFailure",
				tool_input: { command: "bun run test" },
				error: "Command timed out",
			}),
		).toBe("YEN Test Run failed\nCommand: bun run test");
	});

	test("posts nothing for a command the operator stopped", () => {
		expect(
			posted({
				hook_event_name: "PostToolUseFailure",
				tool_input: { command: "bun run test" },
				error: "",
				is_interrupt: true,
			}),
		).toBe("");
	});

	test("posts nothing when a command only starts in the background", () => {
		expect(
			posted({
				hook_event_name: "PostToolUse",
				tool_input: { command: "bun run test", run_in_background: true },
				duration_ms: 12,
			}),
		).toBe("");
	});

	test("posts nothing for an ordinary command", () => {
		expect(
			posted({
				hook_event_name: "PostToolUse",
				tool_input: { command: "ls" },
				duration_ms: 3,
			}),
		).toBe("");
	});
});

describe("the hook settings", () => {
	const settings = JSON.parse(
		readFileSync(join(repoRoot, ".claude/settings.json"), "utf8"),
	);
	type Group = { matcher: string; hooks: { command: string }[] };
	const wired = (event: string, tool: string) =>
		((settings.hooks[event] ?? []) as Group[])
			.filter((group) => group.matcher === tool)
			.flatMap((group) => group.hooks.map((hook) => hook.command))
			.map((command) => command.replace("$CLAUDE_PROJECT_DIR/", ""));

	test("each guard runs before the tool it guards", () => {
		expect(wired("PreToolUse", "Bash").sort()).toEqual([
			".claude/hooks/block-rm.sh",
			".claude/hooks/guard-codesign-deep.sh",
		]);
		for (const tool of ["Edit", "Write"])
			expect(wired("PreToolUse", tool).sort(), tool).toEqual([
				".claude/hooks/guard-sensitive-file.sh",
				".claude/hooks/guard-upstream-names.sh",
				".claude/hooks/guard-vendor.sh",
			]);
	});

	test("the notification hears a finished and a failed command", () => {
		for (const event of ["PostToolUse", "PostToolUseFailure"])
			expect(wired(event, "Bash"), event).toEqual([
				".claude/hooks/notify-complete.sh",
			]);
	});

	test("every hook file is wired, and every wired file is there", () => {
		const files = [...new Bun.Glob("*.sh").scanSync({ cwd: hooks })].map(
			(name) => `.claude/hooks/${name}`,
		);
		const commands = new Set(
			["PreToolUse", "PostToolUse", "PostToolUseFailure"].flatMap((event) =>
				["Bash", "Edit", "Write"].flatMap((tool) => wired(event, tool)),
			),
		);
		expect([...commands].sort()).toEqual(files.sort());
	});
});
