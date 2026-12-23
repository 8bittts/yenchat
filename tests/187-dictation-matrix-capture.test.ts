import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
	cpSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

// The capture harness of the dictation live matrix starts the test build
// beside nothing else that owns the hotkey. It must tell a running YEN from a
// process that only names the app in its arguments, such as a shell that
// searches for it, and it must say when its own shell is a YEN pane, because
// that window closes with the app. A persistent-session pane hangs off a zmx
// process whose parent is launchd, so YEN is not among its ancestors.
//
// The dictation subsystem prints its structured lines to stdout, and the
// harness sends that stdout to a file. stdio block-buffers a file, so a short
// run showed no live line and Ctrl-C left an empty log. Foundation turns the
// buffer off when NSUnbufferedIO is YES. The harness follows the log with a
// reader process and must stop it when the capture ends; it once stopped only
// the filter beside it, so each capture left a reader behind.

const repoRoot = resolve(import.meta.dir, "..");
const harnessRelativePath = "scripts/native/02-dictation-live-matrix.sh";
const installedYen = "/Applications/YEN.app/Contents/MacOS/yen";
const terminalAppShell = [
	"100|101|-zsh",
	"101|102|login -pf dev",
	"102|1|/System/Applications/Utilities/Terminal.app/Contents/MacOS/Terminal",
];

// Answers the `ps` forms the harness uses from a table of `pid|ppid|args`
// rows. The executable of a row is the first word of its arguments. A pid the
// table does not hold is the harness's own parent, which is the first row.
const psStub = `#!/bin/bash
field=""; pid=""
while [ $# -gt 0 ]; do
  case "$1" in
    -o|-axo) field="$2"; [ "$1" = -axo ] && pid=all; shift 2 ;;
    -p) pid="$2"; shift 2 ;;
    *) shift ;;
  esac
done
if [ "$pid" = all ]; then
  case "$field" in
    comm=) cut -d'|' -f3- "$PS_TABLE" | cut -d' ' -f1 ;;
    *) cut -d'|' -f3- "$PS_TABLE" ;;
  esac
  exit 0
fi
row="$(grep "^$pid|" "$PS_TABLE" | head -1)"
[ -n "$row" ] || row="$(head -1 "$PS_TABLE")"
case "$field" in
  args=) printf '%s\\n' "$row" | cut -d'|' -f3- ;;
  ppid=) printf '%s\\n' "$row" | cut -d'|' -f2 ;;
esac
`;

let root = "";
let launchRecord = "";

beforeAll(() => {
	root = mkdtempSync(join(tmpdir(), "dictation-matrix-capture-"));
	launchRecord = join(root, "test-build-launch");
	for (const path of [
		harnessRelativePath,
		"scripts/lib/host-app.sh",
		"yen-cli/lib/macos-version.sh",
	])
		cpSync(join(repoRoot, path), join(root, path));

	// The stand-in test build records how it was started, prints one
	// dictation line and exits, which ends the capture.
	const testBuildDir = join(
		root,
		"host-build/dd/Build/Products/ReleaseLocal/YEN.app/Contents/MacOS",
	);
	mkdirSync(testBuildDir, { recursive: true });
	writeFileSync(
		join(testBuildDir, "yen"),
		[
			"#!/bin/bash",
			`printf 'NSUnbufferedIO=%s\\n' "\${NSUnbufferedIO:-}" > "${launchRecord}"`,
			'echo "DictationController: event=start_requested session=A state=starting recognizer=SpeechAnalyzer"',
			"",
		].join("\n"),
		{ mode: 0o755 },
	);

	mkdirSync(join(root, "bin"));
	writeFileSync(join(root, "bin/ps"), psStub, { mode: 0o755 });
	writeFileSync(join(root, "bin/sw_vers"), "#!/bin/bash\necho 27.0\n", {
		mode: 0o755,
	});
});

function logReaders(): number[] {
	const found = spawnSync("/usr/bin/pgrep", ["-f", `tail .*${root}/`], {
		encoding: "utf8",
	});
	return found.stdout
		.split("\n")
		.filter(Boolean)
		.map((pid) => Number(pid));
}

afterAll(() => {
	for (const pid of logReaders()) {
		try {
			process.kill(pid);
		} catch {
			// The reader already exited.
		}
	}
	rmSync(root, { recursive: true, force: true });
}, 15_000);

function capture(rows: string[]) {
	const table = join(root, "table.ps");
	writeFileSync(table, `${rows.join("\n")}\n`);
	rmSync(launchRecord, { force: true });
	const result = spawnSync(
		"/bin/bash",
		[join(root, harnessRelativePath), "capture"],
		{
			encoding: "utf8",
			timeout: 60_000,
			env: {
				NODE_ENV: "test",
				PATH: `${join(root, "bin")}:/usr/bin:/bin`,
				HOME: root,
				PS_TABLE: table,
				YEN_HOST_WORK: join(root, "host-build"),
			},
		},
	);
	return {
		status: result.status,
		output: result.stdout + result.stderr,
		launch: existsSync(launchRecord)
			? readFileSync(launchRecord, "utf8").trim()
			: null,
	};
}

const runningYen = `900|1|${installedYen}`;

describe("dictation live matrix capture", () => {
	test.each([
		["another terminal app", null, [...terminalAppShell, runningYen]],
		[
			"a pane that YEN started",
			"hosted INSIDE /Applications/YEN.app",
			[
				"100|101|-/bin/zsh",
				"101|102|login -flp dev /bin/zsh",
				`102|1|${installedYen}`,
			],
		],
		[
			"a persistent-session pane",
			"persistent-session pane",
			[
				"100|101|-/bin/zsh",
				"101|1|-/Users/dev/.local/state/yen/zmx/bin/zmx-0113faf5b1ee6b23 attach 71DEBF47-FCBE-4E57-88AC-D6C699871BC0",
				runningYen,
			],
		],
		[
			"a session of another zmx",
			null,
			["100|101|-zsh", "101|1|/opt/homebrew/bin/zmx attach work", runningYen],
		],
	])("refuses to start beside a running YEN, from %s", (_, warning, rows) => {
		const { status, output, launch } = capture(rows);
		expect(output).toContain("[CRITICAL]");
		expect(status).toBe(1);
		expect(launch).toBeNull();
		if (warning === null) expect(output).not.toContain("[WARNING]");
		else expect(output).toContain(warning);
	});

	test("starts beside a process that only names the app, writes each line at once, and ends its log reader", () => {
		const { status, output, launch } = capture([
			...terminalAppShell,
			`900|100|/bin/zsh -c grep -c ${installedYen}`,
		]);
		expect(output).not.toContain("[CRITICAL]");
		expect(launch).toBe("NSUnbufferedIO=YES");
		expect(status).toBe(0);
		expect(logReaders()).toEqual([]);
	}, 60_000);
});
