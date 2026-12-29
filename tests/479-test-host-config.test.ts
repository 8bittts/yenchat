import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

// Both native lanes give the test host a config of its own, so a test run never
// opens or writes the config of the person who runs it.

const root = join(import.meta.dir, "..");
const read = (rel: string) => readFileSync(join(root, rel), "utf8");

describe("the test host's config", () => {
	const plan = JSON.parse(read("yen-app/inherited/macos/YEN.xctestplan")) as {
		defaultOptions: {
			environmentVariableEntries: { key: string; value: string }[];
		};
	};
	const config =
		plan.defaultOptions.environmentVariableEntries.find(
			(entry) => entry.key === "YEN_CONFIG_PATH",
		)?.value ?? "";
	const SMOKE = "scripts/native/01-macos-smoke.sh";
	const SLICE = "scripts/lib/component-xcode-regression.sh";

	/**
	 * Run a lane in a scratch tree with a stub xcodebuild, and return what the
	 * config held at each xcodebuild call. The plan's folder moves to the
	 * scratch tree, so the run neither reads nor writes the real one.
	 */
	function configAtEachCall(lane: string) {
		const dir = mkdtempSync(join(tmpdir(), "yen-test-host-"));
		try {
			const put = (rel: string, text: string) => {
				mkdirSync(dirname(join(dir, rel)), { recursive: true });
				writeFileSync(join(dir, rel), text, { mode: 0o755 });
			};
			const moved = join(dir, "plan");
			for (const rel of [SMOKE, SLICE])
				put(rel, read(rel).replaceAll(dirname(config), moved));
			for (const rel of ["host-app.sh", "native-component-paths.sh"])
				put(`scripts/lib/${rel}`, read(`scripts/lib/${rel}`));
			for (const rel of [
				"scripts/41-lint-swift-view-modifiers.sh",
				"scripts/42-lint-overlay-recurrence-gates.sh",
				"yen-app/YEN.xcodeproj/project.pbxproj",
				"yen-terminal/ghostty/macos/YENKit.xcframework/Info.plist",
				"yen-terminal/ghostty/macos/YENKit.xcframework/libyen.a",
			])
				put(rel, "");
			for (const m of read(SLICE).matchAll(
				/\$REPO_ROOT\/(yen-terminal\/overlays\/macos\/Tests\/[^"]+)"/g,
			))
				put(String(m[1]), "");
			put(
				"bin/python3",
				'#!/bin/bash\n[[ "$1" == */scripts/native/source-fixtures.py && ( "$2" == prepare || "$2" == verify ) && -d "$3" && -d "$4" ]]\n',
			);
			put(
				"bin/bun",
				'#!/bin/bash\ncase "$1" in *143-app-share.ts) exit 0 ;; esac\nprintf fixture > "$2/yen-zstd" && chmod +x "$2/yen-zstd"\n',
			);
			put(
				"bin/xcodebuild",
				`#!/bin/bash
if [[ "$*" == *build-for-testing* ]]; then
    for arg in "$@"; do
        case "$arg" in YEN_HISTORY_DECODER=*) decoder=\${arg#*=} ;; esac
    done
    [[ -x "$decoder" && "$(cat "$decoder")" == fixture ]] || { echo "missing test decoder"; exit 88; }
fi
{ cat "${moved}/${config.slice(dirname(config).length + 1)}" 2>/dev/null || echo absent; } >> "${dir}/seen"
echo "Test run with 2 tests in 1 suite passed"
echo "** TEST EXECUTE SUCCEEDED **"
`,
			);
			const script =
				lane === SMOKE
					? `exec /bin/bash "$REPO_ROOT/${SMOKE}" --fast`
					: `fail() { echo "FAIL: $1"; exit 1; }
gate_unit_ran() { :; }
gate_unit_skipped() { fail "$*"; }
source "$REPO_ROOT/${SLICE}"
run_component_xcode_regression`;
			const r = spawnSync("/bin/bash", ["-c", script], {
				encoding: "utf8",
				env: {
					HOME: dir,
					NODE_ENV: "test",
					PATH: `${join(dir, "bin")}:/usr/bin:/bin`,
					REPO_ROOT: dir,
					TMPDIR: dir,
					YEN_COMPONENT_XCODE_REGRESSION_MODE: "always",
				},
			});
			expect(r.status, `${r.stdout}${r.stderr}`).toBe(0);
			return readFileSync(join(dir, "seen"), "utf8")
				.trim()
				.split("\n")
				.map((line) => line.replace(moved, dirname(config)));
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	}

	const neutral = `working-directory = ${dirname(config)}`;

	for (const lane of [SMOKE, SLICE]) {
		test(`${lane} writes it before each xcodebuild call`, () => {
			expect(config).toStartWith("/tmp/");
			// One call builds the tests and one runs them.
			expect(configAtEachCall(lane)).toEqual([neutral, neutral]);
		});
	}
});
