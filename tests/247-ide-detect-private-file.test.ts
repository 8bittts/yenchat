import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
	chmodSync,
	existsSync,
	mkdirSync,
	readFileSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { createIdeTemp } from "./fixtures/ide-temp";

// The zsh and bash integrations write the first-prompt detect to a file in the
// temporary folder, then evaluate its `export` lines in the user's shell. When
// TMPDIR is unset the folder is /tmp, so another user must not be able to guess
// the file's name, create it first or read it.
const { ideTemp } = createIdeTemp();
const integrations = join(
	process.cwd(),
	"yen-terminal/customizations/shell-integration",
);

type Shell = "bash" | "zsh";

const SHELLS = {
	bash: {
		source: "bash/yen-integration.bash",
		init: ":",
		start: "__yen_ide_start_detect",
		apply: "__yen_ide_apply_detect",
		cleanup: "__yen_ide_cleanup",
		file: "$_yen_ide_detect_file",
		pid: "$_yen_ide_detect_pid",
	},
	zsh: {
		source: "zsh/yen-integration.zsh",
		init: "_yen_deferred_init >/dev/null",
		start: "_yen_ide_start_detect",
		apply: "_yen_ide_apply_detect",
		cleanup: "_yen_ide_cleanup",
		file: "$_YEN_IDE_DETECT_FILE",
		pid: "$_YEN_IDE_DETECT_PID",
	},
} as const;

interface Harness {
	run: (lines: string[]) => Map<string, string>;
	tmp: string;
}

/** A shell with the integration loaded, its own TMPDIR, and optionally a mktemp that always fails. */
function createHarness(shell: Shell, options: { mktemp: boolean }): Harness {
	const root = ideTemp(`yen-detect-private-${shell}-`);
	const bin = join(root, "bin");
	const resources = join(root, "resources");
	const shellDir = join(root, shell);
	const tmp = join(root, "tmp");
	for (const dir of [bin, resources, shellDir, tmp]) mkdirSync(dir);
	const executable = (name: string, text: string) => {
		writeFileSync(join(bin, name), text, "utf8");
		chmodSync(join(bin, name), 0o755);
	};
	executable(
		"yen",
		'#!/bin/bash\n[[ "$1 $2" == "ide detect" ]] || exit 1\nprintf "export YEN_PROJECT_ROOT=%q\\n" "$PWD"\n',
	);
	if (!options.mktemp) executable("mktemp", "#!/bin/bash\nexit 1\n");
	writeFileSync(
		join(shellDir, "bash-preexec.sh"),
		"precmd_functions=()\npreexec_functions=()\n",
		"utf8",
	);
	writeFileSync(join(resources, "version.json"), '{"version":"1.2.3"}', "utf8");
	const script = join(shellDir, "integration");
	writeFileSync(
		script,
		readFileSync(join(integrations, SHELLS[shell].source), "utf8"),
		"utf8",
	);

	return {
		tmp,
		run: (lines) => {
			const result = spawnSync(
				`/bin/${shell}`,
				[
					...(shell === "zsh" ? ["-f"] : ["--norc", "--noprofile"]),
					"-ic",
					[
						"umask 022",
						`source ${JSON.stringify(script)} >/dev/null`,
						SHELLS[shell].init,
						...lines,
					].join("\n"),
				],
				{
					cwd: root,
					encoding: "utf8",
					// A shell that waits on a planted pipe ends here, without `done`.
					killSignal: "SIGKILL",
					timeout: 20_000,
					env: {
						HOME: root,
						NODE_ENV: "test",
						PATH: `${bin}:/usr/bin:/bin`,
						TMPDIR: tmp,
						YEN_BIN_DIR: bin,
						YEN_RESOURCES_DIR: resources,
						YEN_WELCOME_SHOWN: "1",
					},
				},
			);
			const values = new Map<string, string>();
			for (const line of result.stdout.split("\n")) {
				const match = /^([a-z]+)=(.*)$/.exec(line);
				if (match?.[1] !== undefined) values.set(match[1], match[2] ?? "");
			}
			expect(values.get("done"), result.stderr).toBe("yes");
			return values;
		},
	};
}

/** Waits until the background detect ends, at most 5 seconds. */
function waitForDetect(shell: Shell): string {
	return `for _ in {1..200}; do kill -0 "${SHELLS[shell].pid}" 2>/dev/null || break; sleep 0.025; done`;
}

const report = (shell: Shell, name: string) =>
	`printf '${name}=%s\\n' "${SHELLS[shell].file}"`;
const DONE = "printf 'done=yes\\n'";

/** How another user can take a guessed name; `$1` is the name and `$2` a file that exports PLANTED. */
const PLANTS = {
	link: '/bin/ln -s "$2" "$1"',
	// `noclobber` refuses a file and opens a pipe. The other side holds the pipe
	// for 5 seconds, so a shell that opens it goes on and evaluates the lines.
	pipe: `/usr/bin/mkfifo "$1"
/usr/bin/perl -e 'alarm 5; open F, "+<", $ARGV[0]; syswrite F, "export PLANTED=yes\\n"; sleep 10' "$1" </dev/null >/dev/null 2>&1 &
sleep 0.2`,
};

for (const shell of ["zsh", "bash"] as const) {
	const names = SHELLS[shell];
	describe(`the ${shell} detect file`, () => {
		for (const mktemp of [true, false]) {
			const branch = mktemp ? "with mktemp" : "when mktemp fails";

			test(`has a random name ${branch}`, () => {
				const values = createHarness(shell, { mktemp }).run([
					"printf 'shell=%s\\n' \"$$\"",
					names.start,
					report(shell, "first"),
					names.start,
					report(shell, "second"),
					DONE,
				]);
				const prefix = `/yen-ide-detect-${values.get("shell")}-`;
				const [first, second] = ["first", "second"].map((key) => {
					const path = values.get(key) ?? "";
					expect(path).toContain(prefix);
					const tail = path.slice(path.lastIndexOf(prefix) + prefix.length);
					const random = /^\d+\.([A-Za-z0-9]{6,})$/.exec(tail)?.[1];
					expect(random, path).toBeDefined();
					expect(random).not.toContain("XXXX");
					return random;
				});

				expect(second).not.toBe(first);
			});

			test(`only its owner can read ${branch}`, () => {
				const values = createHarness(shell, { mktemp }).run([
					names.start,
					`printf 'mode=%s\\n' "$(/usr/bin/stat -f %Lp "${names.file}")"`,
					DONE,
				]);

				expect(values.get("mode")).toBe("600");
			});

			test(`gives the shell its project and is removed ${branch}`, () => {
				const values = createHarness(shell, { mktemp }).run([
					names.start,
					waitForDetect(shell),
					`printf 'left=%s\\n' "${names.file}"`,
					names.apply,
					"printf 'root=%s\\n' \"$YEN_PROJECT_ROOT\"",
					DONE,
				]);

				expect(values.get("root")).toContain(`yen-detect-private-${shell}-`);
				expect(existsSync(values.get("left") ?? "/")).toBe(false);
			});

			test(`goes when the shell ends before it is read ${branch}`, () => {
				const values = createHarness(shell, { mktemp }).run([
					names.start,
					waitForDetect(shell),
					`printf 'file=%s\\n' "${names.file}"`,
					`[[ -s "${names.file}" ]] && printf 'written=yes\\n'`,
					names.cleanup,
					DONE,
				]);

				expect(values.get("written")).toBe("yes");
				expect(existsSync(values.get("file") ?? "/")).toBe(false);
			});
		}

		test.each(Object.entries(PLANTS))(
			"is never a %s that another user put there first",
			(_, how) => {
				const harness = createHarness(shell, { mktemp: false });
				const target = join(harness.tmp, "target");
				writeFileSync(target, "export PLANTED=yes\n", "utf8");
				const plant = join(harness.tmp, "plant.sh");
				// The same RANDOM seed stands for a guessed name: the first detect
				// shows the name the second one will ask for.
				writeFileSync(plant, `#!/bin/bash\n/bin/rm -f "$1"\n${how}\n`, "utf8");
				chmodSync(plant, 0o755);
				const seq =
					shell === "zsh" ? "_YEN_IDE_DETECT_SEQ" : "_yen_ide_detect_seq";
				const values = harness.run([
					`seq="$${seq}"`,
					"RANDOM=7",
					names.start,
					waitForDetect(shell),
					report(shell, "first"),
					`first="${names.file}"`,
					shell === "zsh"
						? '_YEN_IDE_DETECT_FILE=""'
						: '_yen_ide_detect_file=""',
					`${JSON.stringify(plant)} "$first" ${JSON.stringify(target)}`,
					`${seq}="$seq"`,
					"RANDOM=7",
					names.start,
					waitForDetect(shell),
					report(shell, "second"),
					names.apply,
					"printf 'planted=%s\\n' \"$PLANTED\"",
					DONE,
				]);

				expect(values.get("first")).toContain("yen-ide-detect-");
				expect(values.get("second")).toBe("");
				expect(values.get("planted")).toBe("");
				expect(readFileSync(target, "utf8")).toBe("export PLANTED=yes\n");
			},
		);

		test("leaves no file name behind when the temporary folder is read-only", () => {
			const harness = createHarness(shell, { mktemp: true });
			chmodSync(harness.tmp, 0o500);
			const values = harness.run([names.start, report(shell, "file"), DONE]);
			chmodSync(harness.tmp, 0o700);

			expect(values.get("file")).toBe("");
		});
	});
}
