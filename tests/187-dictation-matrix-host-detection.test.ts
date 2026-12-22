import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
	chmodSync,
	copyFileSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

// The dictation live matrix needs /Applications/YEN.app quit. The capture
// harness must say so when its own shell is a YEN pane, because that window
// closes with the app. A persistent-session pane hangs off a zmx process whose
// parent is launchd, so YEN is not among its ancestors.

const repoRoot = resolve(import.meta.dir, "..");
const harnessRelativePath = "scripts/native/02-dictation-live-matrix.sh";
const installedYen = "/Applications/YEN.app/Contents/MacOS/yen";

// Answers the three `ps` forms the harness uses from a table of
// `pid|ppid|args` rows. A pid the table does not hold is the harness's own
// parent, which is the first row.
const psStub = `#!/bin/bash
field=""; pid=""; all=false
while [ $# -gt 0 ]; do
  case "$1" in
    -o) field="$2"; shift 2 ;;
    -axo) all=true; shift 2 ;;
    -p) pid="$2"; shift 2 ;;
    *) shift ;;
  esac
done
if [ "$all" = true ]; then cut -d'|' -f3- "$PS_TABLE"; exit 0; fi
row="$(grep "^$pid|" "$PS_TABLE" | head -1)"
[ -n "$row" ] || row="$(head -1 "$PS_TABLE")"
case "$field" in
  args=) printf '%s\\n' "$row" | cut -d'|' -f3- ;;
  ppid=) printf '%s\\n' "$row" | cut -d'|' -f2 ;;
esac
`;

let root = "";
let launchMarker = "";

beforeAll(() => {
	root = mkdtempSync(join(tmpdir(), "dictation-matrix-host-"));
	launchMarker = join(root, "test-build-launched");

	mkdirSync(join(root, "scripts/native"), { recursive: true });
	copyFileSync(
		join(repoRoot, harnessRelativePath),
		join(root, harnessRelativePath),
	);
	mkdirSync(join(root, "scripts/lib"), { recursive: true });
	copyFileSync(
		join(repoRoot, "scripts/lib/host-app.sh"),
		join(root, "scripts/lib/host-app.sh"),
	);
	mkdirSync(join(root, "yen-cli/lib"), { recursive: true });
	copyFileSync(
		join(repoRoot, "yen-cli/lib/macos-version.sh"),
		join(root, "yen-cli/lib/macos-version.sh"),
	);

	const testBuildDir = join(
		root,
		"host-build/dd/Build/Products/ReleaseLocal/YEN.app/Contents/MacOS",
	);
	mkdirSync(testBuildDir, { recursive: true });
	writeFileSync(
		join(testBuildDir, "yen"),
		`#!/bin/bash\ntouch "${launchMarker}"\n`,
	);
	chmodSync(join(testBuildDir, "yen"), 0o755);

	mkdirSync(join(root, "bin"), { recursive: true });
	writeFileSync(join(root, "bin/ps"), psStub);
	chmodSync(join(root, "bin/ps"), 0o755);
	writeFileSync(join(root, "bin/sw_vers"), "#!/bin/bash\necho 27.0\n");
	chmodSync(join(root, "bin/sw_vers"), 0o755);
});

afterAll(() => {
	rmSync(root, { recursive: true, force: true });
});

function capture(name: string, rows: string[]) {
	const table = join(root, `${name}.ps`);
	writeFileSync(table, `${rows.join("\n")}\n`);
	const result = spawnSync(
		"/bin/bash",
		[join(root, harnessRelativePath), "capture"],
		{
			encoding: "utf8",
			env: {
				NODE_ENV: "test",
				PATH: `${join(root, "bin")}:/usr/bin:/bin`,
				HOME: root,
				PS_TABLE: table,
				YEN_HOST_WORK: join(root, "host-build"),
			},
		},
	);
	// The installed app is in every table, so the harness must stop before it
	// starts the test build.
	expect(existsSync(launchMarker)).toBe(false);
	return { status: result.status, output: result.stdout + result.stderr };
}

describe("dictation live matrix host detection", () => {
	test("warns in a persistent-session pane, which hangs off zmx and not off YEN", () => {
		const { status, output } = capture("zmx-pane", [
			"100|101|-/bin/zsh",
			"101|1|-/Users/dev/.local/state/yen/zmx/bin/zmx-0113faf5b1ee6b23 attach 71DEBF47-FCBE-4E57-88AC-D6C699871BC0",
			`900|1|${installedYen}`,
		]);

		expect(output).toContain("[WARNING]");
		expect(output).toContain("persistent-session pane");
		expect(output).toContain("[CRITICAL]");
		expect(status).toBe(1);
	});

	test("warns in a pane that YEN started directly", () => {
		const { status, output } = capture("direct-pane", [
			"100|101|-/bin/zsh",
			"101|102|login -flp dev /bin/zsh",
			`102|1|${installedYen}`,
		]);

		expect(output).toContain("[WARNING]");
		expect(output).toContain("hosted INSIDE /Applications/YEN.app");
		expect(status).toBe(1);
	});

	test("does not warn in another terminal app", () => {
		const { status, output } = capture("terminal-app", [
			"100|101|-zsh",
			"101|102|login -pf dev",
			"102|1|/System/Applications/Utilities/Terminal.app/Contents/MacOS/Terminal",
			`900|1|${installedYen}`,
		]);

		expect(output).not.toContain("[WARNING]");
		expect(output).toContain("[CRITICAL]");
		expect(status).toBe(1);
	});

	test("does not warn for a zmx that is not YEN's own", () => {
		const { status, output } = capture("foreign-zmx", [
			"100|101|-zsh",
			"101|1|/opt/homebrew/bin/zmx attach work",
			`900|1|${installedYen}`,
		]);

		expect(output).not.toContain("[WARNING]");
		expect(status).toBe(1);
	});
});
