import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
	chmodSync,
	cpSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

const repoRoot = process.cwd();
test("theme branding gate checks the phase and rejects wrong or missing destinations", () => {
	fixture((root) => {
		const path = "scripts/lib/bundle-resource-phases/01-themes.sh";
		copy(root, path);
		const source = readFileSync(
			join(repoRoot, "scripts/04-verify-branding.sh"),
			"utf8",
		);
		const guard = source.slice(
			source.indexOf("# Check 18:"),
			source.indexOf("# Check 19:"),
		);
		const script = `REPO_ROOT="$PWD"
ISSUES=0
subject_present() { test -f "$2"; }
add_issue() { printf '%s\\n' "$*"; ISSUES=$((ISSUES + 1)); }
${guard}
exit "$ISSUES"`;
		expect(shell(root, script).status).toBe(0);
		write(join(root, path), 'mkdir -p "$APP_PATH/Contents/Resources/themes"\n');
		const wrong = shell(root, script);
		expect(wrong.status).toBe(2);
		expect(wrong.stdout).toContain("still using old Resources/themes/");
		rmSync(join(root, path));
		const missing = shell(root, script);
		expect(missing.status).toBe(1);
		expect(missing.stdout).toContain("Theme bundle phase missing");
	});
});
const phases = [
	"01-preflight.sh",
	"02-prepare.sh",
	"03-overlays.sh",
	"04-build.sh",
	"05-verify.sh",
	"06-package.sh",
];
const phaseRoot = join(repoRoot, "scripts/lib/build-release-phases");

function fixture(run: (root: string) => void) {
	const root = mkdtempSync(join(tmpdir(), "yen-release-phases-"));
	try {
		run(root);
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
}
function write(path: string, content: string) {
	mkdirSync(dirname(path), { recursive: true });
	writeFileSync(path, content);
}
function copy(root: string, path: string) {
	write(join(root, path), readFileSync(join(repoRoot, path), "utf8"));
}
function shell(root: string, script: string, args: string[] = []) {
	return spawnSync("bash", ["-c", script, "fixture", ...args], {
		cwd: root,
		encoding: "utf8",
		env: {
			...process.env,
			TMPDIR: `${root}/`,
			ZIG_GLOBAL_CACHE_DIR: join(root, "zig-cache"),
		},
	});
}
function installOrchestrator(root: string, local = true) {
	copy(root, "yen-terminal/customizations/build-release.sh");
	copy(root, "scripts/lib/phase-timing.sh");
	copy(root, "scripts/lib/zig-sdk-workaround.sh");
	for (const name of ["version-utils", "upstream", "zip-notify"])
		write(join(root, `scripts/lib/${name}.sh`), "# fixture dependency\n");
	write(
		join(root, "scripts/lib/workflow-lock.sh"),
		`
init_shared_workflow_lock() { :; }
acquire_shared_workflow_lock() { echo shared-acquired; }
release_shared_workflow_lock() { echo shared-released; }
acquire_yen_process_lock() { mkdir -p "$1"; printf -v "$2" true; echo process-acquired; }
`,
	);
	for (const [index, name] of phases.entries()) {
		write(
			join(root, "scripts/lib/build-release-phases", name),
			`
test "$BUILD_ONLY" = true
test "$LOCAL_BUILD" = ${local}
test "$(pwd)" = "$REPO_ROOT/yen-terminal"
test "\u0024{sequence:-0}" = ${index}
sequence=${index + 1}
echo "phase=${name}"
`,
		);
	}
}

describe("release build phases", () => {
	test("every declared phase exists and has valid Bash syntax", () => {
		expect(readdirSync(phaseRoot).sort()).toEqual(phases);
		for (const phase of phases) {
			const result = spawnSync("bash", ["-n", join(phaseRoot, phase)], {
				encoding: "utf8",
			});
			expect(result.status, result.stderr).toBe(0);
		}
	});
	test("missing cleanup helper fails before preparation", () =>
		fixture((root) => {
			const result = shell(root, 'REPO_ROOT="$1"; source "$2"', [
				root,
				join(phaseRoot, "02-prepare.sh"),
			]);
			expect(result.status).not.toBe(0);
			expect(result.stderr).toContain("Build cleanup helper missing");
		}));

	test("orchestrator preserves phase order, shell state, and cleanup traps", () =>
		fixture((root) => {
			installOrchestrator(root);
			const result = shell(
				root,
				"bash yen-terminal/customizations/build-release.sh --local",
			);
			expect(result.status, result.stderr).toBe(0);
			expect(
				result.stdout.split("\n").filter((line) => line.startsWith("phase=")),
			).toEqual(phases.map((name) => `phase=${name}`));
			expect(result.stdout).toContain("shared-acquired");
			expect(result.stdout).toContain("process-acquired");
			expect(result.stdout.trim().endsWith("shared-released")).toBe(true);
		}));
	test("a phase that does not parse fails the build", () =>
		fixture((root) => {
			installOrchestrator(root);
			write(
				join(root, "scripts/lib/build-release-phases/05-verify.sh"),
				"if [\n",
			);
			const result = shell(
				root,
				"bash yen-terminal/customizations/build-release.sh --local",
			);
			expect(result.status, result.stdout).not.toBe(0);
			expect(result.stdout).not.toContain("phase=06-package.sh");
		}));
	test("the build progress loop ends when the compiler ends", () => {
		// The loop slept 30 s between looks at the compiler, so a build that
		// ended one second after a look was reported 29 s later. Ten clean
		// builds in a row all read exactly "3m 00s" or "3m 30s".
		const started = performance.now();
		const result = spawnSync(
			"bash",
			[
				"-c",
				'eval "$(sed -n \'/^show_progress() {/,/^}/p\' "$1")"; sleep 1 & show_progress $!',
				"fixture",
				join(phaseRoot, "04-build.sh"),
			],
			{ encoding: "utf8" },
		);
		const elapsedMs = performance.now() - started;
		expect(result.status, result.stderr).toBe(0);
		// The loop reads the clock in whole seconds, twice. A second that ends
		// between the two reads adds one to each figure, so each allows one more.
		expect(result.stdout).toMatch(/Building\.\.\. 0m 0[01]s/);
		expect(result.stdout).toMatch(/Build complete \(0m 0[1-3]s\)/);
		expect(elapsedMs).toBeLessThan(5_000);
	}, 45_000);
	test("orchestrator prints one timing line that names every phase", () =>
		fixture((root) => {
			installOrchestrator(root);
			const result = shell(
				root,
				"bash yen-terminal/customizations/build-release.sh --local",
			);
			expect(result.status, result.stderr).toBe(0);
			const timing = result.stdout
				.split("\n")
				.filter((line) => line.startsWith("TIMING|build-release|"));
			expect(timing.length).toBe(1);
			expect(
				Array.from(
					(timing[0] ?? "").matchAll(/(\d\d-[a-z]+)=\d+s/g),
					(match) => `${match[1]}.sh`,
				),
			).toEqual(phases);
			expect(timing[0]).toMatch(/ total=\d+s$/);
		}));
	test("a failed phase still reports the time of the phases that ran", () =>
		fixture((root) => {
			installOrchestrator(root);
			write(
				join(root, "scripts/lib/build-release-phases/02-prepare.sh"),
				"exit 7\n",
			);
			const result = shell(
				root,
				"bash yen-terminal/customizations/build-release.sh --local",
			);
			expect(result.status, result.stderr).toBe(7);
			expect(result.stdout).toMatch(
				/^TIMING\|build-release\|01-preflight=\d+s 02-prepare=\d+s total=\d+s$/m,
			);
		}));
	// The build phase of a run whose lock refuses the second one.
	test.each([
		["-u YEN_SHARED_WORKFLOW_LOCK_TOKEN", "Another workflow is running"],
		["", "Another build-release.sh process is running"],
	])(
		"a build that a lock refuses leaves the running build its SDK folder (env %s)",
		(env, refusal) =>
			fixture((root) => {
				installOrchestrator(root);
				copy(root, "scripts/lib/workflow-lock.sh");
				const phase = join(
					root,
					"scripts/lib/build-release-phases/04-build.sh",
				);
				write(
					phase,
					`${readFileSync(phase, "utf8")}
ZIG_SDK_WORKAROUND_ORIG_PATH="$PATH"
ZIG_SDK_WORKAROUND_DIR="$TMPDIR/yen-zig-sdk-1"
mkdir "$ZIG_SDK_WORKAROUND_DIR"
env ${env} bash customizations/build-release.sh --local && exit 9
echo "left=$(ls -d "$TMPDIR"/yen-zig-* | wc -l | tr -d ' ')"
`,
				);
				const result = shell(
					root,
					"bash yen-terminal/customizations/build-release.sh --local",
				);
				expect(result.stdout).toContain(refusal);
				expect(result.stdout).toContain("left=1\n");
				expect(result.status, result.stderr).toBe(0);
				expect(
					readdirSync(root).filter((name) => name.startsWith("yen-")),
				).toEqual(["yen-terminal"]);
			}),
	);
	test("missing phase fails and still releases the workflow lock", () =>
		fixture((root) => {
			installOrchestrator(root);
			rmSync(join(root, "scripts/lib/build-release-phases/03-overlays.sh"));
			const result = shell(
				root,
				"bash yen-terminal/customizations/build-release.sh --local",
			);
			expect(result.status, `${result.stdout}\n${result.stderr}`).not.toBe(0);
			expect(result.stderr).toContain("03-overlays.sh");
			expect(result.stdout).toContain("shared-released");
			expect(result.stdout).not.toContain("phase=04-build.sh");
		}));
	test.each([
		["exit 7", 7],
		["kill -TERM $$", 143],
	] as const)(
		"phase termination preserves its failure status: %s",
		(command, status) =>
			fixture((root) => {
				installOrchestrator(root);
				write(
					join(root, "scripts/lib/build-release-phases/02-prepare.sh"),
					`${command}\n`,
				);
				const result = shell(
					root,
					"bash yen-terminal/customizations/build-release.sh --local",
				);
				expect(result.status, result.stderr).toBe(status);
				expect(result.stdout).toContain("shared-released");
				expect(result.stdout).not.toContain("phase=03-overlays.sh");
			}),
	);

	test("a clean build and a build retry keep the caller's own Zig cache", () =>
		fixture((root) => {
			for (const name of ["build-cleanup.sh", "host-app.sh"])
				copy(root, `scripts/lib/${name}`);
			const own = "yen-terminal/ghostty/.yen-zig-global-cache/h/entry";
			for (const step of [
				`cd yen-terminal; LOCAL_BUILD=false; source "$1/02-prepare.sh"`,
				`eval "$(sed -n '/^clear_zig_build_caches() {/,/^}/p' "$1/04-build.sh")"; cd yen-terminal/ghostty; clear_zig_build_caches`,
			]) {
				write(join(root, own), "own");
				write(join(root, "zig-cache/h/entry"), "the caller's");
				const result = shell(root, `REPO_ROOT="$PWD"; ${step}`, [phaseRoot]);
				expect(existsSync(join(root, own)), result.stderr).toBe(false);
				expect(existsSync(join(root, "zig-cache/h/entry"))).toBe(true);
			}
		}));

	/** Lines that each whole log of a clean app build holds. */
	const compiled =
		"SwiftCompile normal arm64 /src/A.swift (in target 'YEN' from project 'YEN')";
	const extracted =
		"ExtractAppIntentsMetadata (in target 'YEN' from project 'YEN')";
	const ended = "** BUILD SUCCEEDED **";

	/** Run the build phase of a real build-release.sh whose app build leaves this log; null leaves none. */
	function buildWithLog(
		root: string,
		log: string | null,
		mode: "--build-only" | "--local" = "--build-only",
	) {
		installOrchestrator(root, mode === "--local");
		const phase = (name: string) =>
			join(root, "scripts/lib/build-release-phases", name);
		write(
			phase("03-overlays.sh"),
			`${readFileSync(phase("03-overlays.sh"), "utf8")}
VERSION=2.000 VERSION_SEMVER=2.0.0
YEN_HOST_WORK="$REPO_ROOT/work" YEN_HOST_APP="$REPO_ROOT/YEN.app"
zip_notify() { :; }
setup_zig_sdk_workaround() { :; }
teardown_zig_sdk_workaround() { :; }
yen_build_engine() { :; }
yen_build_host() { YEN_HOST_BUILD_LOG="$REPO_ROOT/build.log"; }
`,
		);
		write(
			phase("04-build.sh"),
			`${readFileSync(join(phaseRoot, "04-build.sh"), "utf8")}\nsequence=4\n`,
		);
		const intents = "macos/Sources/Features/App Intents";
		mkdirSync(join(root, "yen-terminal/ghostty"), { recursive: true });
		mkdirSync(join(root, "YEN.app/Contents/Resources/Metadata.appintents"), {
			recursive: true,
		});
		for (const name of ["KeybindIntent", "GetTerminalDetailsIntent"])
			write(
				join(root, `yen-terminal/overlays/${intents}/${name}.swift`),
				readFileSync(
					join(repoRoot, `yen-terminal/overlays/${intents}/${name}.swift`),
					"utf8",
				),
			);
		if (log !== null) write(join(root, "build.log"), log);
		return shell(
			root,
			`bash yen-terminal/customizations/build-release.sh ${mode}`,
		);
	}
	test("the build goes on after an app log without a warning that the gates name", () =>
		fixture((root) => {
			const result = buildWithLog(
				root,
				`${compiled}\n/src/A.swift:1:2: warning: 'onChange' was deprecated in macOS 14.0\n${extracted}\n${ended}\n`,
			);
			expect(result.stdout).toContain(
				"macOS concurrency diagnostics gate passed",
			);
			expect(result.stdout).toContain(
				"App Intents build diagnostics gate passed",
			);
			expect(result.stdout).toContain("phase=06-package.sh");
			expect(result.status, result.stderr).toBe(0);
		}));

	test.each([
		[
			"macOS concurrency diagnostics",
			"/src/A.swift:53:62: warning: main actor-isolated static property 'x' can not be referenced from a nonisolated autoclosure",
		],
		[
			"App Intents build diagnostics",
			"appintentsmetadataprocessor[1:2] warning: Metadata extraction skipped, no AppIntents.framework dependency found",
		],
		[
			"App Intents build diagnostics",
			"/src/macos/Sources/Features/App Intents/KeybindIntent.swift:3:4: warning: 'title' is deprecated",
		],
	])("one warning stops the build: %s: %s", (gate, warning) =>
		fixture((root) => {
			const result = buildWithLog(
				root,
				`${compiled}\n${warning}\n${extracted}\n${ended}\n`,
			);
			expect(result.stdout).toContain(`    ${warning}\n`);
			expect(result.stdout).toContain(`ERROR: ${gate} gate failed`);
			expect(result.stdout).not.toContain("phase=05-verify.sh");
			expect(result.status).toBe(1);
		}),
	);

	const noEnd = "build log does not end in a finished build: ";
	test.each([
		["empty", [], "macOS concurrency", noEnd],
		[
			"cut off before its end",
			[compiled, extracted],
			"macOS concurrency",
			noEnd,
		],
		[
			"without a compile step of the app",
			[compiled.replace("target 'YEN'", "target 'Other'"), extracted, ended],
			"macOS concurrency",
			"build log shows no SwiftCompile step of the app: ",
		],
		[
			"without the App Intents step of the app",
			[compiled, ended],
			"App Intents build",
			"build log shows no ExtractAppIntentsMetadata step of the app: ",
		],
	])("an app log that is %s stops the build", (_, lines, gate, finding) =>
		fixture((root) => {
			const result = buildWithLog(root, lines.map((l) => `${l}\n`).join(""));
			expect(result.stdout).toContain(`    ${finding}`);
			expect(result.stdout).toContain(`ERROR: ${gate} diagnostics gate failed`);
			expect(result.stdout).not.toContain("phase=05-verify.sh");
			expect(result.status).toBe(1);
		}),
	);

	test("a local build that had nothing to compile goes on, and still needs its end", () =>
		fixture((root) => {
			const unchanged = buildWithLog(root, `${ended}\n`, "--local");
			expect(unchanged.stdout).toContain("phase=06-package.sh");
			expect(unchanged.status, unchanged.stderr).toBe(0);
			const empty = buildWithLog(root, "", "--local");
			expect(empty.stdout).toContain(noEnd);
			expect(empty.status).toBe(1);
		}));

	test("a build that left no app log stops", () =>
		fixture((root) => {
			const result = buildWithLog(root, null);
			expect(result.stdout).toContain("build log missing: ");
			expect(result.stdout).not.toContain("phase=05-verify.sh");
			expect(result.status).toBe(1);
		}));

	test("a Mac without the signing key builds, and says that the key was not compared", () =>
		fixture((root) => {
			write(
				join(root, "prepare-engine.sh"),
				"echo '  Engine patches: 0 applied, 1 already in place'; echo '  Engine prepared'\n",
			);
			const keyTool = join(root, "tools/sparkle/bin/generate_keys");
			write(
				join(root, "Info.plist"),
				'<plist version="1.0"><dict><key>SUPublicEDKey</key><string>key=</string></dict></plist>',
			);
			const build = (answer: string) => {
				write(keyTool, `#!/bin/bash\n${answer}\n`);
				chmodSync(keyTool, 0o755);
				return shell(
					root,
					'set -eo pipefail; REPO_ROOT="$PWD"; YEN_HOST_INFO_PLIST=Info.plist; source "$1"; echo NEXT_PHASE',
					[join(phaseRoot, "03-overlays.sh")],
				);
			};
			const without = build(
				"echo 'ERROR! No existing signing key found!' >&2; exit 1",
			);
			expect(without.stdout).toContain("SUPublicEDKey not compared");
			expect(without.stdout).toContain("NEXT_PHASE");
			expect(without.status).toBe(0);

			const same = build("echo key=");
			expect(same.stdout).toContain("SUPublicEDKey pre-build check passed");
			expect(same.status).toBe(0);
			const other = build("echo other=");
			expect(other.stdout).toContain("SUPublicEDKey mismatch");
			expect(other.status).toBe(1);
			rmSync(join(root, "Info.plist"));
			const gone = build("echo key=");
			expect(gone.stdout).toContain("SUPublicEDKey mismatch");
			expect(gone.status).toBe(1);
		}));

	test("the verify phase refuses a built app that trusts another key, or that has no plist", () =>
		fixture((root) => {
			for (const script of [
				"lib/verify-macos-floor",
				"12-verify-vendor-audit",
				"04-verify-branding",
			])
				write(join(root, `scripts/${script}.sh`), ":\n");
			const verify = (expected: string) =>
				shell(
					root,
					`set -eo pipefail; REPO_ROOT="$PWD"; YEN_HOST_APP=YEN.app; EXPECTED_SUPUBLIC_EDKEY=${expected}
yen_app_commit_matches() { :; }; git() { :; }; zip_notify() { :; }
eval "$(sed -n '/^assert_su_public_ed_key() {/,/^}/p' "$1/03-overlays.sh")"
source "$1/05-verify.sh"; echo NEXT_PHASE`,
					[phaseRoot],
				);
			write(
				join(root, "YEN.app/Contents/Info.plist"),
				'<plist version="1.0"><dict><key>SUPublicEDKey</key><string>key=</string></dict></plist>',
			);
			expect(verify("key=").stdout).toContain("NEXT_PHASE");
			expect(verify("other=").stdout).not.toContain("NEXT_PHASE");
			rmSync(join(root, "YEN.app/Contents/Info.plist"));
			const gone = verify("key=");
			expect(gone.stdout).toContain("SUPublicEDKey mismatch in built app");
			expect(gone.status).toBe(1);
		}));

	test.each(["true", "false"])(
		"build-only mode never finalizes (local=%s)",
		(local) =>
			fixture((root) => {
				const fakeBin = join(root, "bin");
				write(join(fakeBin, "codesign"), '#!/bin/bash\nprintf "SIGNED\\n"\n');
				chmodSync(join(fakeBin, "codesign"), 0o755);
				write(
					join(root, "customizations/finalize-build.sh"),
					"echo UNEXPECTED_FINALIZE; exit 9\n",
				);
				const result = shell(
					root,
					'PATH="$1:$PATH"; BUILD_ONLY=true; LOCAL_BUILD="$2"; BUILT_APP=fixture.app; source "$3"',
					[fakeBin, local, join(phaseRoot, "06-package.sh")],
				);
				expect(result.status, result.stderr).toBe(0);
				expect(result.stdout).toContain("BUILD COMPLETE");
				expect(result.stdout).not.toContain("UNEXPECTED_FINALIZE");
			}),
	);
	test("shipping mode propagates finalizer failure", () =>
		fixture((root) => {
			write(
				join(root, "customizations/finalize-build.sh"),
				"echo FINALIZER_RAN; exit 9\n",
			);
			const result = shell(
				root,
				'zip_notify() { echo "NOTICE:$1"; }; BUILD_ONLY=false; VERSION=1.260; source "$1"',
				[join(phaseRoot, "06-package.sh")],
			);
			expect(result.status, `${result.stdout}\n${result.stderr}`).not.toBe(0);
			expect(result.stdout).toContain("FINALIZER_RAN");
			expect(result.stdout).toContain("NOTICE:Release FAILED");
		}));
});

const finalizePhases = [
	"01-preflight.sh",
	"02-services.sh",
	"03-sign.sh",
	"04-dmg.sh",
	"05-metadata.sh",
	"06-appcast.sh",
	"07-upload.sh",
];
const finalizeRoot = join(repoRoot, "scripts/lib/finalize-build-phases");

function installFinalizer(root: string) {
	copy(root, "yen-terminal/customizations/finalize-build.sh");
	copy(root, "yen-terminal/customizations/generate-appcast.sh");
	copy(root, "scripts/lib/finalize-cleanup.sh");
	copy(root, "scripts/lib/phase-timing.sh");
	copy(root, "scripts/lib/release-files.sh");
	copy(root, "scripts/lib/release-constants.sh");
	copy(root, "scripts/lib/version-utils.sh");
	write(
		join(root, "scripts/release/check-feed.ts"),
		'console.log("RAN|release-feed|build=1260 files=1");\n',
	);
	write(join(root, "package.json"), "{}\n");
	// The pack record names a commit of another version, so this release is an
	// ordinary one.
	write(join(root, "public/stable/version.json"), '{ "version": "1.259" }\n');
	const git = (...args: string[]) => {
		const r = spawnSync("git", args, { cwd: root, encoding: "utf8" });
		expect(r.status, r.stderr).toBe(0);
		return r.stdout.trim();
	};
	git("init", "-q");
	git("add", "public/stable/version.json");
	git("commit", "-qm", "fixture");
	write(
		join(root, "rebuild/build/candidate/pack.json"),
		`{ "commit": "${git("rev-parse", "HEAD")}" }\n`,
	);
	write(
		join(root, "scripts/lib/zip-notify.sh"),
		'zip_notify() { echo "NOTICE:$1"; }\n',
	);
	write(
		join(root, "scripts/lib/workflow-lock.sh"),
		`
init_shared_workflow_lock() { :; }
acquire_shared_workflow_lock() { echo shared-acquired; }
release_shared_workflow_lock() { echo shared-released; }
acquire_yen_process_lock() { mkdir -p "$1"; printf -v "$2" true; echo process-acquired; }
`,
	);
	for (const [index, name] of finalizePhases.entries()) {
		write(
			join(root, "scripts/lib/finalize-build-phases", name),
			`
test "\u0024{sequence:-0}" = ${index}
sequence=${index + 1}
echo "phase=${name}"
VERSION=1.260
DMG_FILENAME=fixture.dmg
RELEASE_DIR="$REPO_ROOT/scripts"; STABLE_DIR="$RELEASE_DIR"
DMG_PATH="$REPO_ROOT/release.dmg"
printf fixture > "$DMG_PATH"
`,
		);
	}
	const dmgPhase = join(root, "scripts/lib/finalize-build-phases/04-dmg.sh");
	write(
		dmgPhase,
		readFileSync(dmgPhase, "utf8") +
			`
STAGING_DIR="$REPO_ROOT/staging"
DMG_TEMP="$REPO_ROOT/dmg/temp.dmg"
mkdir -p "$STAGING_DIR" "$(dirname "$DMG_TEMP")"
printf temporary > "$DMG_TEMP"
source "$REPO_ROOT/scripts/lib/finalize-cleanup.sh"
`,
	);
}

describe("release finalization phases", () => {
	test("declared finalization phases exist and parse in Bash", () => {
		// --publish runs 01-publish.sh in place of the phases that make the files.
		const declared = [...finalizePhases, "01-publish.sh"].sort();
		expect(readdirSync(finalizeRoot).sort()).toEqual(declared);
		for (const phase of declared) {
			const result = spawnSync("bash", ["-n", join(finalizeRoot, phase)], {
				encoding: "utf8",
			});
			expect(result.status, result.stderr).toBe(0);
		}
	});
	test("orchestrator shares state and chains staging cleanup with lock release", () =>
		fixture((root) => {
			installFinalizer(root);
			const result = shell(
				root,
				"bash yen-terminal/customizations/finalize-build.sh",
			);
			expect(result.status, result.stderr).toBe(0);
			expect(
				result.stdout.split("\n").filter((line) => line.startsWith("phase=")),
			).toEqual(finalizePhases.map((name) => `phase=${name}`));
			expect(result.stdout).toContain("Release packaged: v1.260");
			expect(result.stdout.match(/shared-released/g)?.length).toBe(1);
			// One timing line, with every phase, printed before the lock goes:
			// the cleanup helper replaces the EXIT trap part of the way through.
			const timing = result.stdout
				.split("\n")
				.filter((line) => line.startsWith("TIMING|finalize-build|"));
			expect(timing.length).toBe(1);
			expect(
				Array.from(
					(timing[0] ?? "").matchAll(/(\d\d-[a-z]+)=\d+s/g),
					(match) => `${match[1]}.sh`,
				),
			).toEqual(finalizePhases);
			expect(result.stdout.indexOf("TIMING|finalize-build|")).toBeLessThan(
				result.stdout.indexOf("shared-released"),
			);
			expect(existsSync(join(root, "staging"))).toBe(false);
			expect(existsSync(join(root, "dmg"))).toBe(false);
			expect(existsSync(join(root, "release.dmg"))).toBe(true);
		}));
	test.each(["03-sign.sh", "05-metadata.sh"])(
		"missing phase fails before or after staging: %s",
		(phase) =>
			fixture((root) => {
				installFinalizer(root);
				rmSync(join(root, "scripts/lib/finalize-build-phases", phase));
				const result = shell(
					root,
					"bash yen-terminal/customizations/finalize-build.sh",
				);
				expect(result.status, result.stdout).not.toBe(0);
				expect(result.stderr).toContain(
					"Finalize source missing or unreadable:",
				);
				expect(result.stderr).toContain(phase);
				expect(result.stdout.match(/shared-released/g)?.length).toBe(1);
				expect(existsSync(join(root, "staging"))).toBe(false);
				expect(existsSync(join(root, "dmg"))).toBe(false);
			}),
	);
	test.each([
		["exit 7", 7],
		["kill -TERM $$", 143],
	] as const)(
		"staging cleanup preserves failure status: %s",
		(command, status) =>
			fixture((root) => {
				installFinalizer(root);
				write(
					join(root, "scripts/lib/finalize-build-phases/05-metadata.sh"),
					`${command}\n`,
				);
				const result = shell(
					root,
					"bash yen-terminal/customizations/finalize-build.sh",
				);
				expect(result.status, result.stderr).toBe(status);
				expect(result.stdout.match(/shared-released/g)?.length).toBe(1);
				expect(existsSync(join(root, "staging"))).toBe(false);
				expect(existsSync(join(root, "dmg"))).toBe(false);
				expect(result.stdout).not.toContain("phase=06-appcast.sh");
			}),
	);
	test("an interrupted image layout leaves no image mounted", () =>
		fixture((root) => {
			const volume = join(root, "volume/YEN");
			mkdirSync(volume, { recursive: true });
			write(join(root, "app/YEN.app/Contents/Info.plist"), "app");
			copy(root, "scripts/lib/finalize-cleanup.sh");
			const phase = readFileSync(join(finalizeRoot, "04-dmg.sh"), "utf8");
			expect(phase).toContain("(/Volumes/'");
			write(
				join(root, "04-dmg.sh"),
				phase.replace("(/Volumes/'", `(${root}/volume/'`),
			);
			const run = (layout: string) => {
				write(join(root, "calls"), "");
				return shell(
					root,
					`
set -eo pipefail
REPO_ROOT="$PWD"; SCRIPT_DIR="$PWD"; RELEASE_DIR="$PWD"; BUILD_PATH=app/YEN.app; VERSION=1.260; VERSION_FILENAME=1260
source "$1/version-utils.sh"
require_finalize_source() { :; }
release_finalize_lock() { echo LOCK_RELEASED; }
finalize_exit_code() { return "$1"; }
detach_stale_yen_mounts() { :; }
hdiutil() {
 echo "$*" >> "$REPO_ROOT/calls"
 [ "$1" != attach ] || printf '/dev/disk9s1\\tApple_HFS\\t%s\\n' "$REPO_ROOT/volume/YEN"
}
open() { :; }; sleep() { :; }; SetFile() { :; }
osascript() { [ "$#" -eq 0 ] || { echo YEN; return 0; }; ${layout}; }
trap 'exit 143' TERM
source ./04-dmg.sh
`,
					[join(repoRoot, "scripts/lib")],
				);
			};
			const detaches = () =>
				readFileSync(join(root, "calls"), "utf8")
					.split("\n")
					.filter((line) => line.startsWith("detach "));
			const interrupted = run("kill -TERM $$");
			expect(interrupted.status, interrupted.stderr).toBe(143);
			expect(detaches()).toEqual([`detach ${volume} -force`]);
			expect(interrupted.stdout).toContain("LOCK_RELEASED");

			// Another image can be at this path after the detach, so it runs once.
			const finished = run("return 0");
			expect(finished.stdout).toContain("LOCK_RELEASED");
			expect(detaches()).toEqual([`detach ${volume} -force`]);
		}));
	test("signing retries timestamp failures and retains pressure state", () =>
		fixture((root) => {
			write(join(root, "calls"), "0");
			const result = shell(
				root,
				`
source "$1"
CALLS="$2/calls"
codesign() {
 count=$(cat "$CALLS"); count=$((count+1)); printf '%s' "$count" > "$CALLS"
 if [ "$count" = 1 ]; then echo 'timestamp unavailable' >&2; return 1; fi
 return 0
}
# Replace real waiting with a fixture-only trace.
sleep() { printf '%s\\n' "$1" >> "$CALLS.sleep"; }
sign_with_retry fixture.app
echo "PRESSURE=$SIGN_TIMESTAMP_PRESSURE_SEEN"
`,
				[join(finalizeRoot, "02-services.sh"), root],
			);
			expect(result.status, result.stderr).toBe(0);
			expect(readFileSync(join(root, "calls"), "utf8")).toBe("2");
			expect(readFileSync(join(root, "calls.sleep"), "utf8")).toBe("10\n1\n");
			expect(result.stdout).toContain("PRESSURE=1");
		}));
	test("signing fails immediately for non-timestamp errors", () =>
		fixture((root) => {
			const result = shell(
				root,
				`
source "$1"
codesign() { echo 'certificate missing' >&2; return 1; }
sleep() { echo UNEXPECTED_RETRY; }
sign_with_retry fixture.app
`,
				[join(finalizeRoot, "02-services.sh")],
			);
			expect(result.status).not.toBe(0);
			expect(result.stderr).toContain("certificate missing");
			expect(result.stdout).not.toContain("UNEXPECTED_RETRY");
		}));
	// tests/552 runs both functions against a release that exists.
	const upload = (gh: string, file: string) =>
		`
source "$2"
source "$1"
CALLS="$PWD/calls"; RELEASE_DIR=files; EXPECTED_COMMIT=built
JUDGED_FILES=$(release_file_digests files)
gh() {
 case "$1 $2" in
  "release view") echo 'release not found' >&2; return 1 ;;
  "release upload") ${gh} ;;
 esac
}
sleep() { :; }
upload_github_release_asset_retry "delta (fixture)" files/${file} v1.000 && echo UPLOADED
`;
	const libraries = [
		join(finalizeRoot, "02-services.sh"),
		join(repoRoot, "scripts/lib/release-files.sh"),
	];
	test("release asset upload retries a transient network error", () =>
		fixture((root) => {
			write(join(root, "calls"), "0");
			write(join(root, "files/a.delta"), "delta");
			const result = shell(
				root,
				upload(
					`count=$(($(cat "$CALLS")+1)); echo $count > "$CALLS"
  [ "$count" = 1 ] && { echo 'net/http: TLS handshake timeout'; return 1; }; return 0`,
					"a.delta",
				),
				libraries,
			);
			expect(result.status, result.stderr).toBe(0);
			expect(readFileSync(join(root, "calls"), "utf8")).toBe("2\n");
			expect(result.stdout).toContain("network error (attempt 1/5)");
			expect(result.stdout).toContain("UPLOADED");
		}));
	test("release asset upload fails at once on a non-transient error", () =>
		fixture((root) => {
			write(join(root, "files/a.dmg"), "dmg");
			const result = shell(
				root,
				upload("echo 'HTTP 403: Resource not accessible'; return 1", "a.dmg"),
				libraries,
			);
			expect(result.status).not.toBe(0);
			expect(result.stdout).toContain("Failed to upload delta");
			expect(result.stdout).not.toContain("retrying");
		}));
	test("release asset upload fails closed on a missing file", () =>
		fixture((root) => {
			write(join(root, "files/a.dmg"), "dmg");
			const result = shell(
				root,
				upload("echo UNEXPECTED_UPLOAD; return 0", "missing.dmg"),
				libraries,
			);
			expect(result.status).not.toBe(0);
			expect(result.stdout).toContain("not found");
			expect(result.stdout).not.toContain("UNEXPECTED_UPLOAD");
		}));
	test.each(["release view", "api"])(
		"release creation fails closed when GitHub does not answer: %s",
		(call) =>
			fixture((root) => {
				const result = shell(
					root,
					`
source "$2"
source "$1"
RELEASE_DIR=.; EXPECTED_COMMIT=built
gh() {
 case "$1 $2" in
  "${call}"*) echo 'HTTP 401: Bad credentials' >&2; return 1 ;;
  "release view") echo 'release not found' >&2; return 1 ;;
  "release create") echo UNEXPECTED_CREATE ;;
 esac
}
ensure_github_release v1.000 "YEN 1.000" notes
`,
					libraries,
				);
				expect(result.status).not.toBe(0);
				expect(result.stdout).toContain("HTTP 401");
				expect(result.stdout).not.toContain("UNEXPECTED_CREATE");
			}),
	);
	test.each([
		["200", 0],
		["503", 1],
		["", 1],
	] as const)("public upload verification fails closed: %s", (http, status) =>
		fixture((root) => {
			const result = shell(
				root,
				`
source "$1"
HTTP_STATUS="$2"
YEN_RELEASE_URL_VERIFY_ATTEMPTS=3
YEN_RELEASE_URL_VERIFY_DELAY_SECONDS=0
curl() { printf '%s' "$HTTP_STATUS"; }
verify_public_url fixture https://example.invalid/fixture HEAD
echo VERIFIED
`,
				[join(finalizeRoot, "02-services.sh"), http],
			);
			expect(result.status, result.stderr).toBe(status);
			if (status === 0) expect(result.stdout).toContain("VERIFIED");
			else expect(result.stdout).toContain("upload verification failed");
		}),
	);
	test("public upload verification waits out a brief 404 after upload", () =>
		fixture((root) => {
			const result = shell(
				root,
				`
source "$1"
YEN_RELEASE_URL_VERIFY_ATTEMPTS=3
YEN_RELEASE_URL_VERIFY_DELAY_SECONDS=0
# curl runs inside $(...), so the call count lives in a file, not a variable.
curl() { echo probe >> "$PWD/probes"; if [ "$(wc -l < "$PWD/probes")" -lt 2 ]; then printf 404; else printf 200; fi; }
verify_public_url fixture https://example.invalid/fixture.sha256
echo "VERIFIED after $(wc -l < "$PWD/probes" | tr -d ' ')"
`,
				[join(finalizeRoot, "02-services.sh")],
			);
			expect(result.status, result.stderr).toBe(0);
			expect(result.stdout).toContain("HTTP 404 on attempt 1/3");
			expect(result.stdout).toContain("VERIFIED after 2");
		}));
	test("public upload verification stops after its last attempt", () =>
		fixture((root) => {
			const result = shell(
				root,
				`
source "$1"
YEN_RELEASE_URL_VERIFY_ATTEMPTS=3
YEN_RELEASE_URL_VERIFY_DELAY_SECONDS=0
curl() { echo probe >> "$PWD/probes"; printf 404; }
verify_public_url fixture https://example.invalid/fixture.sha256
echo UNEXPECTED
`,
				[join(finalizeRoot, "02-services.sh")],
			);
			expect(result.status).not.toBe(0);
			expect(result.stdout).toContain("HTTP 404 after 3 attempts");
			expect(result.stdout).not.toContain("UNEXPECTED");
			expect(
				readFileSync(join(root, "probes"), "utf8").trim().split("\n"),
			).toHaveLength(3);
		}));
	test("public upload verification waits about three minutes by default", () =>
		fixture((root) => {
			// v1.272 and v1.273 both saw the asset host answer 404 for over a
			// minute after a correct upload; the default window must outlast that.
			const result = shell(
				root,
				`
source "$1"
unset YEN_RELEASE_URL_VERIFY_ATTEMPTS YEN_RELEASE_URL_VERIFY_DELAY_SECONDS
curl() { printf 404; }
sleep() { echo "$1" >> "$PWD/slept"; }
verify_public_url fixture https://example.invalid/fixture.sha256
echo UNEXPECTED
`,
				[join(finalizeRoot, "02-services.sh")],
			);
			expect(result.status).not.toBe(0);
			expect(result.stdout).not.toContain("UNEXPECTED");
			const waited = readFileSync(join(root, "slept"), "utf8")
				.trim()
				.split("\n")
				.reduce((sum, seconds) => sum + Number(seconds), 0);
			expect(waited).toBeGreaterThanOrEqual(170);
		}));
	test.each(["0", "x", "-1"])(
		"public upload verification refuses a bad attempt count: %p",
		(attempts) =>
			fixture((root) => {
				const result = shell(
					root,
					`
source "$1"
YEN_RELEASE_URL_VERIFY_ATTEMPTS="$2"
curl() { printf 200; }
verify_public_url fixture https://example.invalid/fixture
echo UNEXPECTED
`,
					[join(finalizeRoot, "02-services.sh"), attempts],
				);
				expect(result.status).not.toBe(0);
				expect(result.stdout).not.toContain("UNEXPECTED");
			}),
	);
});

const bundlePhases = [
	"01-themes.sh",
	"02-cli-resources.sh",
	"03-binaries.sh",
	"04-yazi.sh",
	"05-shell-integration.sh",
	"06-locales.sh",
];
function installBundleOrchestrator(root: string) {
	copy(root, "yen-terminal/customizations/bundle-yen-resources.sh");
	write(
		join(root, "scripts/lib/version-utils.sh"),
		"get_version() { echo 1.260; }; get_version_int() { echo 1260; }; get_git_commit() { echo fixture; }\n",
	);
	write(
		join(root, "scripts/lib/python-utils.sh"),
		"require_python3() { :; }\n",
	);
	write(join(root, "public/stable/version.json"), "{}\n");
	mkdirSync(join(root, "YEN.app"));
	for (const [index, name] of bundlePhases.entries()) {
		write(
			join(root, "scripts/lib/bundle-resource-phases", name),
			`
test "$VERSION" = 1.260
test "$COMMIT" = fixture
test "\u0024{sequence:-0}" = ${index}
sequence=${index + 1}
echo "phase=${name}"
`,
		);
	}
}
function runBundle(root: string) {
	return shell(
		root,
		'bash yen-terminal/customizations/bundle-yen-resources.sh "$1/YEN.app"',
		[root],
	);
}
describe("resource bundling phases", () => {
	test("declared phases exist and parse with Bash", () => {
		const directory = join(repoRoot, "scripts/lib/bundle-resource-phases");
		expect(readdirSync(directory).sort()).toEqual(bundlePhases);
		for (const name of bundlePhases) {
			const result = spawnSync("/bin/bash", ["-n", join(directory, name)], {
				encoding: "utf8",
			});
			expect(result.status, result.stderr).toBe(0);
		}
	});
	test("orchestrator preserves phase order and shared variables", () =>
		fixture((root) => {
			installBundleOrchestrator(root);
			const result = runBundle(root);
			expect(result.status, result.stdout + result.stderr).toBe(0);
			expect(Array.from(result.stdout.match(/phase=.+/g) ?? [])).toEqual(
				bundlePhases.map((name) => `phase=${name}`),
			);
			expect(result.stdout).toContain(
				"Done. YEN resources bundled successfully.",
			);
		}));
	test("missing phase fails even after a cleanup trap is installed", () =>
		fixture((root) => {
			installBundleOrchestrator(root);
			write(
				join(root, "scripts/lib/bundle-resource-phases/01-themes.sh"),
				"trap 'echo cleanup' EXIT\n",
			);
			rmSync(
				join(root, "scripts/lib/bundle-resource-phases/02-cli-resources.sh"),
			);
			const result = runBundle(root);
			expect(result.status).toBe(1);
			expect(result.stderr).toContain("resource bundling source missing:");
			expect(result.stdout).toContain("cleanup");
		}));
	test("phase failure stops before later resources", () =>
		fixture((root) => {
			installBundleOrchestrator(root);
			write(
				join(root, "scripts/lib/bundle-resource-phases/03-binaries.sh"),
				"exit 7\n",
			);
			const result = runBundle(root);
			expect(result.status).toBe(7);
			expect(Array.from(result.stdout.match(/phase=.+/g) ?? [])).toEqual(
				bundlePhases.slice(0, 2).map((name) => `phase=${name}`),
			);
		}));
	test("CLI phase copies resources, ships no fixtures and updates an actual bundle plist", () =>
		fixture((root) => {
			for (const name of ["commands", "lib", "fixtures"])
				write(join(root, "cli", name, "payload"), name);
			// The build scripts read the macOS minimum from the checkout; nothing in
			// the bundle calls it, so the bundle ships no copy.
			write(join(root, "cli/lib/macos-version.sh"), "YEN_MIN_MACOS=27.0\n");
			const staleFixtures = join(root, "YEN.app/Contents/Resources/fixtures");
			write(join(staleFixtures, "ide-benchmark/payload"), "stale");
			const custom = "yen-terminal/customizations";
			const resources: [string, string][] = [
				["icons/YENMenuMark.svg", "YENMenuMark.svg"],
				["notices/MovingPaper.txt", "Notices/MovingPaper.txt"],
			];
			for (const [source] of resources) copy(root, join(custom, source));
			write(join(root, "YEN.app/Contents/Resources/stale"), "stale");
			const retiredNotice = join(
				root,
				"YEN.app/Contents/Resources/Notices/Retired.txt",
			);
			write(retiredNotice, "retired");
			write(
				join(root, "YEN.app/Contents/Info.plist"),
				'<?xml version="1.0" encoding="UTF-8"?><plist version="1.0"><dict><key>CFBundleShortVersionString</key><string>old</string><key>CFBundleVersion</key><string>1</string><key>YENBuild</key><string>old</string><key>YENCommit</key><string>old</string></dict></plist>',
			);
			const result = shell(
				root,
				'set -e; APP_PATH="$1/YEN.app"; YEN_CLI_DIR="$1/cli"; CUSTOMIZATIONS_DIR="$1/yen-terminal/customizations"; VERSION=1.260; VERSION_INT=1260; COMMIT=fixture; source "$2"',
				[
					root,
					join(
						repoRoot,
						"scripts/lib/bundle-resource-phases/02-cli-resources.sh",
					),
				],
			);
			expect(result.status, result.stdout + result.stderr).toBe(0);
			for (const name of ["commands", "lib"])
				expect(
					readFileSync(
						join(root, "YEN.app/Contents/Resources", name, "payload"),
						"utf8",
					),
				).toBe(name);
			expect(existsSync(staleFixtures)).toBe(false);
			expect(
				existsSync(
					join(root, "YEN.app/Contents/Resources/lib/macos-version.sh"),
				),
			).toBe(false);
			for (const [source, destination] of resources) {
				expect(
					readFileSync(join(root, "YEN.app/Contents/Resources", destination)),
				).toEqual(readFileSync(join(repoRoot, custom, source)));
			}
			expect(existsSync(retiredNotice)).toBe(false);
			const plist = spawnSync(
				"/usr/libexec/PlistBuddy",
				["-c", "Print :YENCommit", join(root, "YEN.app/Contents/Info.plist")],
				{ encoding: "utf8" },
			);
			expect(plist.status).toBe(0);
			expect(plist.stdout.trim()).toBe("fixture");
		}));
});

test("shell resource phase allows absent optional upstream integrations", () =>
	fixture((root) => {
		const custom = "yen-terminal/customizations/";
		for (const file of [
			"shell-integration/zsh/yen-integration.zsh",
			"shell-integration/bash/yen-integration.bash",
		])
			copy(root, custom + file);
		copy(root, "scripts/lib/shell-integration-files.sh");
		// The engine build's zsh and bash files, without fish, elvish or nushell.
		cpSync(
			join(repoRoot, "tests/fixtures/engine-shell-integration"),
			join(root, "yen-terminal/ghostty/zig-out/share/yen/shell-integration"),
			{ recursive: true },
		);
		// An earlier build left the banner that 2.000 no longer ships.
		const staleBanner = join(
			root,
			"YEN.app/Contents/Resources/yen/shell-integration/yen-welcome.sh",
		);
		write(staleBanner, "# stale\n");
		copy(root, "yen-cli/lib/macos-version.sh");
		copy(root, "scripts/lib/json-utils.py");
		write(join(root, "version.json"), '{"minOS":"13.0"}\n');
		const result = shell(
			root,
			'set -e; PROJECT_ROOT="$1"; YEN_TERMINAL_DIR="$1/yen-terminal"; YEN_CLI_DIR="$1/yen-cli"; APP_PATH="$1/YEN.app"; CUSTOMIZATIONS_DIR="$1/yen-terminal/customizations"; VERSION_JSON="$1/version.json"; source "$2"; echo shell-phase-complete',
			[
				root,
				join(
					repoRoot,
					"scripts/lib/bundle-resource-phases/05-shell-integration.sh",
				),
			],
		);
		expect(result.status, result.stdout + result.stderr).toBe(0);
		expect(result.stdout).toContain("shell-phase-complete");
		expect(
			JSON.parse(
				readFileSync(
					join(root, "YEN.app/Contents/Resources/yen/version.json"),
					"utf8",
				),
			).minOS,
		).toBe("27.0");
		expect(
			JSON.parse(readFileSync(join(root, "version.json"), "utf8")).minOS,
		).toBe("13.0");
		expect(
			existsSync(
				join(
					root,
					"YEN.app/Contents/Resources/yen/shell-integration/bash/yen.bash",
				),
			),
		).toBe(true);
		expect(existsSync(staleBanner)).toBe(false);
	}));

test("locale verification rejects an empty catalog set", () =>
	fixture((root) => {
		for (const path of ["locale", "yen/themes", "yen/shell-integration"])
			mkdirSync(join(root, "YEN.app/Contents/Resources", path), {
				recursive: true,
			});
		const result = shell(root, 'set -e; APP_PATH="$1/YEN.app"; source "$2"', [
			root,
			join(repoRoot, "scripts/lib/bundle-resource-phases/06-locales.sh"),
		]);
		expect(result.status).toBe(1);
		expect(result.stdout).toContain(
			"ERROR: no locale catalogs found for resource verification",
		);
	}));

test("locale phase rebrands and verifies a real compiled catalog", () =>
	fixture((root) => {
		for (const name of ["yen-locale-in.XXXXXX.po", "yen-locale-out.XXXXXX.po"])
			write(join(root, name), "other run");
		for (const path of [
			"locale/en/LC_MESSAGES",
			"yen/themes",
			"yen/shell-integration",
		])
			mkdirSync(join(root, "YEN.app/Contents/Resources", path), {
				recursive: true,
			});
		write(
			join(root, "catalog.po"),
			'msgid ""\nmsgstr ""\n"Content-Type: text/plain; charset=UTF-8\\n"\n"Language: en\\n"\n\nmsgid "Ghostty window"\nmsgstr "Ghostty window"\n',
		);
		const catalog = join(
			root,
			"YEN.app/Contents/Resources/locale/en/LC_MESSAGES/com.yenchat.yen.mo",
		);
		const compile = spawnSync(
			"msgfmt",
			["-o", catalog, join(root, "catalog.po")],
			{ encoding: "utf8" },
		);
		expect(compile.status, compile.stderr).toBe(0);
		const result = shell(root, 'set -e; APP_PATH="$1/YEN.app"; source "$2"', [
			root,
			join(repoRoot, "scripts/lib/bundle-resource-phases/06-locales.sh"),
		]);
		expect(result.status, result.stdout + result.stderr).toBe(0);
		expect(result.stdout).toContain("Verified 1 locale catalogs");
		const decoded = spawnSync("msgunfmt", [catalog], { encoding: "utf8" });
		expect(decoded.status).toBe(0);
		expect(decoded.stdout).toContain('msgstr "YEN window"');
		for (const name of ["yen-locale-in.XXXXXX.po", "yen-locale-out.XXXXXX.po"])
			expect(readFileSync(join(root, name), "utf8")).toBe("other run");
	}));
